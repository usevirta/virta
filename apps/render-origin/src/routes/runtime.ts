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

/** Subresource integrity of a bundle (`sha384-<base64>`), for the `integrity` of its script. */
export function bundleIntegrity(content: Buffer): string {
  return `sha384-${createHash("sha384").update(content).digest("base64")}`;
}

type LoadedBundle = {
  version: string;
  integrity: string;
  body: Buffer;
  mtimeMs: number;
  size: number;
};

/** Snapshot engine versions an instance keeps serving after a rebuild replaced them. */
export const SNAPSHOT_ENGINE_RETAINED_VERSIONS = 8;

/**
 * Serves a built bundle of `packages/runtime` from `path`: the runtime, or the snapshot engine
 * that frames load only to replay or record a snapshot. The file is read lazily and reloaded when
 * it changes on disk (watch builds in development). Its current version is served, and the
 * `retain - 1` versions before it seen by this instance: a manifest the editor fetched before a
 * rebuild still names a version that loads (the web app refetches the manifest when it fails).
 */
export class RuntimeBundle {
  private loaded: LoadedBundle | undefined;
  /** Earlier versions, oldest first. */
  private readonly previous = new Map<string, LoadedBundle>();
  private missingLogged = false;

  constructor(
    private readonly path: string,
    private readonly name = "Runtime bundle",
    private readonly retain = 1,
  ) {}

  /** The bundle of `version`, current or retained; undefined when this instance has none. */
  async find(version: string): Promise<LoadedBundle | undefined> {
    const current = await this.current();
    if (current?.version === version) return current;
    return this.previous.get(version);
  }

  async current(): Promise<LoadedBundle | undefined> {
    let info;
    try {
      info = await stat(this.path);
    } catch {
      if (!this.missingLogged) {
        writeLog({ level: "warn", message: `${this.name} not found`, path: this.path });
        this.missingLogged = true;
      }
      this.retire();
      return undefined;
    }
    this.missingLogged = false;
    if (this.loaded?.mtimeMs === info.mtimeMs && this.loaded.size === info.size) return this.loaded;
    const body = await readFile(this.path);
    this.retire();
    const version = runtimeBundleVersion(body);
    this.previous.delete(version);
    this.loaded = {
      version,
      integrity: bundleIntegrity(body),
      body,
      mtimeMs: info.mtimeMs,
      size: info.size,
    };
    return this.loaded;
  }

  /** The loaded bundle stops being current: kept among the retained ones, the oldest dropped. */
  private retire(): void {
    const replaced = this.loaded;
    this.loaded = undefined;
    if (!replaced || this.retain <= 1) return;
    this.previous.delete(replaced.version);
    this.previous.set(replaced.version, replaced);
    for (const version of this.previous.keys()) {
      if (this.previous.size < this.retain) break;
      this.previous.delete(version);
    }
  }
}

/** `GET|HEAD /runtime/<version>.js` and `/runtime/snapshot/<version>.js`. */
export async function handleRuntime(
  req: IncomingMessage,
  res: ServerResponse,
  version: string,
  bundle: RuntimeBundle,
): Promise<void> {
  const current = RUNTIME_VERSION_PATTERN.test(version) ? await bundle.find(version) : undefined;
  if (!current) {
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
 * can compose frame documents that load it (`{ version, url }`, url relative to this origin),
 * and the snapshot engine's (`snapshotEngine: { version, url, integrity }`), left out while its
 * file is missing: frames then report their snapshot as failed and still render.
 */
export async function handleRuntimeManifest(
  req: IncomingMessage,
  res: ServerResponse,
  bundle: RuntimeBundle,
  snapshotEngine: RuntimeBundle,
): Promise<void> {
  const current = await bundle.current();
  if (!current) {
    sendError(res, 503, "internal", "Runtime bundle unavailable");
    return;
  }
  const engine = await snapshotEngine.current();
  const body = Buffer.from(
    JSON.stringify({
      version: current.version,
      url: `/runtime/${current.version}.js`,
      ...(engine && {
        snapshotEngine: {
          version: engine.version,
          url: `/runtime/snapshot/${engine.version}.js`,
          integrity: engine.integrity,
        },
      }),
    }),
  );
  res.writeHead(200, {
    ...BASE_HEADERS,
    "content-type": "application/json; charset=utf-8",
    "content-length": body.length,
    "cache-control": `public, max-age=${RUNTIME_MANIFEST_MAX_AGE_SECONDS}`,
  });
  res.end(req.method === "HEAD" ? undefined : body);
}
