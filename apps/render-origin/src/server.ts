import { createServer as createHttpServer } from "node:http";
import { FRAME_SHELL_PATH, frameShellCsp } from "@virta/render/frame-shell";
import { BASE_HEADERS, sendError, writeLog } from "./http";
import { handleAsset } from "./routes/asset";
import { handleFrameShell } from "./routes/frame-shell";
import { handleRuntime, handleRuntimeManifest } from "./routes/runtime";
import type { AssetCache, CacheStats } from "./cache";
import type { RuntimeBundle } from "./routes/runtime";
import type { AssetVerifier } from "./signing";
import type { AssetLookup, ObjectStore } from "./storage";
import type { Server } from "node:http";

export type RenderOriginDeps = {
  /** Web origins allowed to embed the frame shell, unrestricted when omitted. */
  frameAncestors?: readonly string[];
  verify: AssetVerifier;
  lookup: AssetLookup;
  store: ObjectStore;
  cache: AssetCache;
  runtime: RuntimeBundle;
  /** The snapshot engine, loaded by frames that replay or record a snapshot. */
  snapshotEngine: RuntimeBundle;
  /** Current time in milliseconds for cache lifetimes; injectable for tests. */
  now?: () => number;
};

export type RenderOriginMetrics = { assetCache: CacheStats; storeFetches: number };

export type RenderOrigin = { server: Server; metrics(): RenderOriginMetrics };

/** `/a/<assetId>` (the original) or `/a/<assetId>/<variant>` (a rendition). */
const ASSET_PATH = /^\/a\/([^/]+)(?:\/([^/]+))?$/;
const RUNTIME_PATH = /^\/runtime\/([^/]+)\.js$/;
const SNAPSHOT_ENGINE_PATH = /^\/runtime\/snapshot\/([^/]+)\.js$/;
const RUNTIME_MANIFEST_PATH = "/runtime/manifest.json";

/**
 * The render origin serves the frame shell, signed workspace assets and the runtime bundle to
 * frames with an opaque origin (03 · Rendering, 09 · Storage).
 */
export function createRenderOrigin(deps: RenderOriginDeps): RenderOrigin {
  let storeFetches = 0;
  const assetDeps = { ...deps, onStoreFetch: () => void storeFetches++ };
  const shellPolicy = frameShellCsp(deps.frameAncestors);

  const server = createHttpServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://render-origin.invalid");
    const method = req.method ?? "GET";

    if (url.pathname === "/health") {
      res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }
    if (url.pathname === FRAME_SHELL_PATH) {
      handleFrameShell(req, res, shellPolicy);
      return;
    }
    const asset = ASSET_PATH.exec(url.pathname);
    const runtime = asset ? null : RUNTIME_PATH.exec(url.pathname);
    const engine = asset || runtime ? null : SNAPSHOT_ENGINE_PATH.exec(url.pathname);
    const manifest = url.pathname === RUNTIME_MANIFEST_PATH;
    if (!asset && !runtime && !engine && !manifest) {
      sendError(res, 404, "not_found", "Not found");
      return;
    }
    if (method === "OPTIONS") {
      res.writeHead(204, {
        ...BASE_HEADERS,
        "access-control-allow-methods": "GET, HEAD",
        "access-control-max-age": "86400",
      });
      res.end();
      return;
    }
    if (method !== "GET" && method !== "HEAD") {
      sendError(res, 405, "validation", "Method not allowed", { allow: "GET, HEAD, OPTIONS" });
      return;
    }

    const handled = asset
      ? handleAsset(req, res, decodeSegment(asset[1] ?? ""), url.searchParams, assetDeps, asset[2])
      : manifest
        ? handleRuntimeManifest(req, res, deps.runtime, deps.snapshotEngine)
        : engine
          ? handleRuntime(req, res, decodeSegment(engine[1] ?? ""), deps.snapshotEngine)
          : handleRuntime(req, res, decodeSegment(runtime?.[1] ?? ""), deps.runtime);
    handled.catch((error: unknown) => {
      writeLog({
        level: "error",
        message: "Render origin request failed",
        path: url.pathname,
        error: error instanceof Error ? error.message : String(error),
      });
      if (!res.headersSent) sendError(res, 500, "internal", "Internal error");
      else res.destroy();
    });
  });

  return {
    server,
    metrics: () => ({ assetCache: deps.cache.stats(), storeFetches }),
  };
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return "";
  }
}
