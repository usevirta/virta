import { useEffect, useState } from "react";
import { z } from "zod";
import type { FrameDocumentInput } from "./FrameHost";

/** What frames need from the outside: a composer bound to the render origin and runtime. */
export type FrameEnv = {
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

/** `GET /runtime/manifest.json` of the render origin. */
export const RuntimeManifest = z.object({
  version: z.string().regex(/^[0-9a-f]{16}$/),
  url: z.string(),
});
export type RuntimeManifest = z.infer<typeof RuntimeManifest>;

export async function fetchRuntimeManifest(
  renderOrigin: string,
  fetcher: typeof fetch = fetch,
): Promise<RuntimeManifest> {
  const response = await fetcher(new URL("/runtime/manifest.json", renderOrigin), {
    credentials: "omit",
  });
  if (!response.ok) throw new Error(`Runtime manifest: HTTP ${response.status}`);
  return RuntimeManifest.parse(await response.json());
}

/** After a failure the next frame that mounts tries again, at most this often. */
const RETRY_MS = 5_000;

let pending: Promise<FrameEnv> | null = null;
let failedAt = 0;

/**
 * Loads the frame environment once per session: the runtime version from the render origin
 * manifest and the composer (`@virta/render` brings parse5, so it is fetched on demand) with the
 * component engine bundle, inlined into the documents of pages that use components.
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
      return {
        compose: ({ source, meta, dataset, snapshot, components }) =>
          composeFrameDocument({
            mode: "editor",
            source,
            meta,
            dataset: dataset ?? null,
            renderOrigin,
            runtimeVersion: manifest.version,
            snapshot,
            componentDefinitions: components,
            componentEngine,
          }),
      };
    })();
    pending.catch(() => {
      failedAt = Date.now();
    });
  }
  return pending;
}

/**
 * The frame environment once `wanted` (a frame is about to render); null while it loads or is not
 * wanted, `failed` when the render origin is unreachable.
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
  return env;
}
