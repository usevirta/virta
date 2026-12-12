import { createHash } from "node:crypto";
import { assetRefKey, type AssetReference } from "@virta/render";
import { ConflictError } from "@virta/schema";
import { ALLOWED_MIMES } from "@virta/schema/asset-mime";
import { relativeTo } from "./file-tree";
import { slugBase } from "./pages";
import type { FileTree } from "./file-tree";

/** The loader supplies only readable, ready bytes (sanitized bytes for SVGs). */
export interface ExportAsset {
  name: string;
  mime: string;
  bytes: Uint8Array;
}

export interface AssetCatalog {
  assets: ReadonlyMap<string, ExportAsset>;
  aliases?: ReadonlyMap<string, string>;
}

/** A server-granted capability scoped to one workspace/project public prefix.
 * Never accept the publisher or the base URL from serialized export options. */
export interface PublicDestination {
  baseUrl: string;
  put: (path: string, bytes: Uint8Array, mime: string) => Promise<void>;
}

function publicBase(value: string) {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    /[?#]/.test(value) ||
    !/^\/[a-zA-Z0-9_/-]*$/.test(url.pathname) ||
    (value !== url.href && value + "/" !== url.href)
  ) {
    throw new ConflictError("Expected a public HTTPS export prefix");
  }
  return url.href.replace(/\/?$/, "/");
}

const known = new Set(Object.values(ALLOWED_MIMES).flat());
function extension(mime: string) {
  if (!known.has(mime)) throw new ConflictError("Unsupported export asset type");
  if (mime === "text/javascript") return "js";
  if (mime === "image/svg+xml") return "svg";
  if (mime === "image/jpeg") return "jpg";
  return mime.slice(mime.indexOf("/") + 1);
}

/** One allocation table per export. Resolve synchronously during composition, publish only
 * after all stages succeed. Content-addressed public paths survive concurrent exports. */
export function createAssetExport(
  catalog: AssetCatalog,
  destination?: PublicDestination,
  publicDir = false,
) {
  const base = destination && publicBase(destination.baseUrl);
  const paths = new Map<string, string>();
  const files = new Map<string, ExportAsset>();
  const next = new Map<string, number>();
  function resolveAsset(ref: AssetReference, from: string) {
    const id = ref.kind === "alias" ? catalog.aliases?.get(ref.alias) : ref.id;
    const asset = id && catalog.assets.get(id);
    if (!id || !asset) throw new ConflictError(`Missing asset://${assetRefKey(ref)}`);
    let path = paths.get(id);
    if (!path) {
      const ext = extension(asset.mime);
      if (base) {
        path = `assets/${createHash("sha256").update(asset.bytes).digest("hex")}.${ext}`;
      } else {
        const stem = slugBase(asset.name.replace(/\.[^.]+$/, ""), "asset");
        const key = `assets/${stem}.${ext}`;
        path = key;
        let n = next.get(key) ?? 2;
        while (files.has(path)) path = `assets/${stem}-${n++}.${ext}`;
        next.set(key, n);
      }
      files.set(path, asset);
      paths.set(id, path);
    }
    return base ? base + path : publicDir ? "/" + path : relativeTo(from, path);
  }
  async function finish(tree: FileTree) {
    for (const [path, asset] of files) {
      if (destination) await destination.put(path, asset.bytes, asset.mime);
      else tree.set(publicDir ? "public/" + path : path, asset.bytes);
    }
  }
  return { resolveAsset, finish };
}
