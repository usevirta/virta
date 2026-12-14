import { frameShellUrl } from "@virta/render/frame-shell";
import { useEffect, useState } from "react";
import { z } from "zod";
import { setSnapshotEngineRefresher } from "./engine-refresh";
import type { FrameDocumentInput } from "./FrameHost";

/** What frames need from the outside: a composer bound to the render origin and runtime. */
export type FrameEnv = {
  shellUrl?: string | null;
  compose: (input: FrameDocumentInput) => string;
};

const DEV_RENDER_ORIGIN = "http://localhost:3105";

/**
 * `VITE_RENDER_ORIGIN_URL` when set, the local render origin in development, null otherwise (the
 * render origin is a separate origin by design, so there is no same-origin fallback).
 */
export function resolveRenderOrigin(env: {
  VITE_RENDER_ORIGIN_URL?: string;
  DEV: boolean;
}): string | null {
  const configured = env.VITE_RENDER_ORIGIN_URL?.trim();
  if (configured) return configured;
  return env.DEV ? DEV_RENDER_ORIGIN : null;
}

const BundleVersion = z.string().regex(/^[0-9a-f]{16}$/);

/**
 * `GET /runtime/manifest.json` of the render origin. The snapshot engine is absent while the
 * render origin has none: frames with a snapshot then report it as failed.
 */
export const RuntimeManifest = z.object({
  version: BundleVersion,
  url: z.string(),
  snapshotEngine: z
    .object({
      version: BundleVersion,
      url: z.string(),
      integrity: z.string().regex(/^sha384-[A-Za-z0-9+/]{64}$/),
    })
    .optional(),
});
export type RuntimeManifest = z.infer<typeof RuntimeManifest>;

/**
 * `fresh` bypasses the HTTP cache (the manifest may be cached for a minute): for a refresh, which
 * must see a new build.
 */
export async function fetchRuntimeManifest(
  renderOrigin: string,
  fetcher: typeof fetch = fetch,
  fresh = false,
): Promise<RuntimeManifest> {
  const response = await fetcher(new URL("/runtime/manifest.json", renderOrigin), {
    credentials: "omit",
    ...(fresh ? { cache: "no-store" as const } : {}),
  });
  if (!response.ok) throw new Error(`Runtime manifest: HTTP ${response.status}`);
  return RuntimeManifest.parse(await response.json());
}

/** After a failure the next frame that mounts tries again, at most this often. */
const RETRY_MS = 5_000;

let pending: Promise<FrameEnv> | null = null;
let failedAt = 0;
/** Called with the new environment when a manifest refresh changed it. */
const envListeners = new Set<(env: FrameEnv) => void>();
let refreshing = false;
let refreshedAt = 0;
/** Refreshes are at least this far apart, whoever asks (every failed frame does). */
const REFRESH_MIN_INTERVAL_MS = 2_000;
let refreshManifest: (() => Promise<void>) | null = null;
setSnapshotEngineRefresher(refreshManifestSoon);

/**
 * Loads the frame environment once per session: the runtime and snapshot engine versions from
 * the render origin manifest and the composer (`@virta/render` brings parse5, so it is fetched on
 * demand) with the component engine bundle, inlined into the documents of pages that use
 * components. The manifest is fetched again (`refreshManifestSoon`) when a frame needs the
 * snapshot engine and the manifest names none, or the engine it names did not load.
 */
export function loadFrameEnv(): Promise<FrameEnv> {
  if (pending === null || (failedAt > 0 && Date.now() - failedAt > RETRY_MS)) {
    failedAt = 0;
    const renderOrigin = resolveRenderOrigin(import.meta.env);
    pending = (async () => {
      if (renderOrigin === null) throw new Error("No render origin configured");
      const [{ composeFrameDocument }, { default: componentEngine }, manifest] = await Promise.all([
        import("@virta/render"),
        import("virtual:virta-component-engine"),
        fetchRuntimeManifest(renderOrigin),
      ]);
      const envFor = (current: RuntimeManifest): FrameEnv => ({
        shellUrl: frameShellUrl(renderOrigin),
        compose: ({
          source,
          meta,
          allowFrames,
          dataset,
          snapshot,
          components,
          resolveAsset,
          tokensCss,
          tailwindCss,
          iconRefs,
          htmlAttributes,
          imports,
          importAllowlist,
        }) => {
          if (snapshot && !current.snapshotEngine) refreshManifestSoon();
          return composeFrameDocument({
            mode: "editor",
            source,
            meta,
            allowFrames,
            dataset: dataset ?? null,
            renderOrigin,
            runtimeVersion: current.version,
            snapshot,
            snapshotEngine: current.snapshotEngine,
            componentDefinitions: components,
            componentEngine,
            ...(iconRefs ? { iconRefs } : {}),
            ...(resolveAsset ? { resolveAsset } : {}),
            tailwindCss: tailwindCss ?? "",
            ...(tokensCss === undefined ? {} : { tokensCss }),
            ...(htmlAttributes ? { htmlAttributes } : {}),
            ...(imports?.length ? { imports } : {}),
            ...(importAllowlist?.length ? { importAllowlist } : {}),
          });
        },
      });
      let current = manifest;
      refreshManifest = async () => {
        const next = await fetchRuntimeManifest(renderOrigin, fetch, true);
        if (JSON.stringify(next) === JSON.stringify(current)) return;
        current = next;
        const env = envFor(next);
        pending = Promise.resolve(env);
        for (const listener of envListeners) listener(env);
      };
      return envFor(manifest);
    })();
    pending.catch(() => {
      failedAt = Date.now();
    });
  }
  return pending;
}

/**
 * Fetches the manifest again, at most once per `REFRESH_MIN_INTERVAL_MS`: a frame needs the snapshot engine and
 * the manifest names none, or the engine it names did not load (a rebuild or a deployment
 * replaced it; `refreshSnapshotEngine`). A changed manifest gives a new environment, which
 * reloads the frames.
 */
function refreshManifestSoon(): void {
  if (refreshing || refreshManifest === null || Date.now() - refreshedAt < REFRESH_MIN_INTERVAL_MS)
    return;
  refreshing = true;
  refreshedAt = Date.now();
  refreshManifest()
    .catch(() => undefined)
    .finally(() => {
      refreshing = false;
    });
}

/**
 * The frame environment once `wanted` (a frame is about to render); null while it loads or is not
 * wanted, `failed` when the render origin is unreachable. A refreshed manifest replaces it.
 */
export function useFrameEnv(wanted: boolean): FrameEnv | "failed" | null {
  const [env, setEnv] = useState<FrameEnv | "failed" | null>(null);
  const load = wanted && env === null;
  useEffect(() => {
    if (!load) return;
    let live = true;
    loadFrameEnv().then(
      (loaded) => {
        if (live) setEnv(loaded);
      },
      () => {
        if (live) setEnv("failed");
      },
    );
    return () => {
      live = false;
    };
  }, [load]);
  const loaded = env !== null && env !== "failed";
  useEffect(() => {
    if (!loaded) return;
    const listener = (next: FrameEnv) => {
      setEnv(next);
    };
    envListeners.add(listener);
    return () => {
      envListeners.delete(listener);
    };
  }, [loaded]);
  return env;
}
