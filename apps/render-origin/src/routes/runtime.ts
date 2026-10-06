import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { BASE_HEADERS, IMMUTABLE_CACHE_CONTROL, sendError, writeLog } from "../http";
import type { IncomingMessage, ServerResponse } from "node:http";

/** Versions are opaque path-safe labels; anything else never touches the file system. */
export const RUNTIME_VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * Version of a runtime bundle: a prefix of its sha256. Tying the URL to the content is what makes
 * `immutable` caching safe; whoever composes frame documents computes the same value.
 */
export function runtimeBundleVersion(content: Buffer): string {
  return createHash("sha256").update(content).digest("hex").slice(0, 16);
}

type LoadedBundle = { version: string; body: Buffer; mtimeMs: number; size: number };

/**
 * Serves the built runtime bundle from `path`. The file is read lazily and reloaded when it
 * changes on disk (watch builds in development); only its current version is served.
 */
export class RuntimeBundle {
  private loaded: LoadedBundle | undefined;
  private missingLogged = false;

  constructor(private readonly path: string) {}

  async current(): Promise<LoadedBundle | undefined> {
    let info;
    try {
      info = await stat(this.path);
    } catch {
      if (!this.missingLogged) {
        writeLog({ level: "warn", message: "Runtime bundle not found", path: this.path });
        this.missingLogged = true;
      }
      this.loaded = undefined;
      return undefined;
    }
    this.missingLogged = false;
    if (this.loaded?.mtimeMs === info.mtimeMs && this.loaded.size === info.size) return this.loaded;
    const body = await readFile(this.path);
    this.loaded = {
      version: runtimeBundleVersion(body),
      body,
      mtimeMs: info.mtimeMs,
      size: info.size,
    };
    return this.loaded;
  }
}

/** `GET|HEAD /runtime/<version>.js`. */
export async function handleRuntime(
  req: IncomingMessage,
  res: ServerResponse,
  version: string,
  bundle: RuntimeBundle,
): Promise<void> {
  const current = RUNTIME_VERSION_PATTERN.test(version) ? await bundle.current() : undefined;
  if (!current || current.version !== version) {
    sendError(res, 404, "not_found", "Unknown runtime version");
    return;
  }
  res.writeHead(200, {
    ...BASE_HEADERS,
    "content-type": "text/javascript; charset=utf-8",
    "content-length": current.body.length,
    "cache-control": IMMUTABLE_CACHE_CONTROL,
    etag: `"${current.version}"`,
  });
  res.end(req.method === "HEAD" ? undefined : current.body);
}

/** The manifest may be cached briefly: a rebuilt bundle is picked up within this many seconds. */
export const RUNTIME_MANIFEST_MAX_AGE_SECONDS = 60;

/**
 * `GET|HEAD /runtime/manifest.json`: the current runtime version and its path, so the web app
 * can compose frame documents that load it (`{ version, url }`, url relative to this origin).
 */
export async function handleRuntimeManifest(
  req: IncomingMessage,
  res: ServerResponse,
  bundle: RuntimeBundle,
): Promise<void> {
  const current = await bundle.current();
  if (!current) {
    sendError(res, 503, "internal", "Runtime bundle unavailable");
    return;
  }
  const body = Buffer.from(
    JSON.stringify({ version: current.version, url: `/runtime/${current.version}.js` }),
  );
  res.writeHead(200, {
    ...BASE_HEADERS,
    "content-type": "application/json; charset=utf-8",
    "content-length": body.length,
    "cache-control": `public, max-age=${RUNTIME_MANIFEST_MAX_AGE_SECONDS}`,
  });
  res.end(req.method === "HEAD" ? undefined : body);
}
