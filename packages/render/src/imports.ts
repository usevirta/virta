import { normalizeImportOrigin, type ImportOriginGrant } from "./csp";
import { escapeHtmlAttribute } from "./escape";
import type { AssetResolver } from "./assets";

/*
 * External imports in frames (07 · External libraries, 14 · Security): CSS sheets and ESM bundles
 * stored as assets, loaded only inside the sandboxed frame, from their resolved URL (the render
 * origin in the editor, a relative path in exports), each with the subresource integrity of the
 * bytes the import is pinned to. A file that changed, or an import without a valid hash, never
 * runs. Nothing here fetches or evaluates the files: the browser does, in the frame.
 */

/** One CSS or ESM import, pinned to the SHA-256 of its asset. */
export interface FrameImport {
  /** Import id: orders the imports, so the document is the same for the same imports. */
  id: string;
  kind: "css" | "esm";
  assetId: string;
  /** Lowercase hex SHA-256 of the asset's bytes. */
  sha256: string;
  /**
   * Https origins the imported code asks to reach. Data any editor can write: they reach the
   * frame's CSP only when the workspace allowlist lists them (`grantedImportOrigins`).
   */
  origins?: readonly string[];
}

/** An origin of the workspace allowlist, as the server keeps it (managed by workspace admins). */
export interface ImportOriginRule {
  origin: string;
  allowConnect: boolean;
}

const SHA256_HEX = /^[0-9a-f]{64}$/;
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** `sha256-<base64>` of a hex SHA-256 (the `integrity` attribute); null when it is not one. */
export function sha256Integrity(hex: string): string | null {
  if (!SHA256_HEX.test(hex)) return null;
  const bytes = hex.match(/../g)!.map((pair) => parseInt(pair, 16));
  let out = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const [a = 0, b = 0, c = 0] = bytes.slice(index, index + 3);
    const left = bytes.length - index;
    const chunk = (a << 16) | (b << 8) | c;
    out += BASE64[(chunk >> 18) & 63]! + BASE64[(chunk >> 12) & 63]!;
    out += left > 1 ? BASE64[(chunk >> 6) & 63]! : "=";
    out += left > 2 ? BASE64[chunk & 63]! : "=";
  }
  return `sha256-${out}`;
}

/** Imports in a stable order: by id. */
export function sortedImports(imports: readonly FrameImport[]): FrameImport[] {
  return [...imports].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/**
 * The origins the imports declare that the allowlist grants, normalized, each once and sorted:
 * the intersection of the two, so neither alone widens the CSP. `connect` comes from the
 * allowlist only.
 */
export function grantedImportOrigins(
  imports: readonly FrameImport[],
  allowlist: readonly ImportOriginRule[],
): ImportOriginGrant[] {
  const rules = new Map<string, boolean>();
  for (const rule of allowlist) {
    const origin = normalizeImportOrigin(rule.origin);
    if (origin !== null) rules.set(origin, (rules.get(origin) ?? false) || rule.allowConnect);
  }
  const granted = new Map<string, boolean>();
  for (const declared of imports.flatMap((entry) => entry.origins ?? [])) {
    const origin = normalizeImportOrigin(declared);
    const connect = origin === null ? undefined : rules.get(origin);
    if (origin !== null && connect !== undefined) granted.set(origin, connect);
  }
  return [...granted]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([origin, connect]) => ({ origin, connect }));
}

export type ImportElementsOptions = {
  resolveAsset?: AssetResolver;
  /**
   * The URL is accepted only from these origins (the editor: render origin and declared ones);
   * null accepts any resolved URL (exports, where the files sit next to the page).
   */
  allowedOrigins: ReadonlySet<string> | null;
};

function allowed(url: string, origins: ReadonlySet<string> | null): boolean {
  if (origins === null) return true;
  try {
    return origins.has(new URL(url).origin);
  } catch {
    return false;
  }
}

/**
 * `<link rel="stylesheet">` and `<script type="module">` elements of the imports, by id, each with
 * its integrity and `crossorigin="anonymous"` (the frame has an opaque origin: integrity needs a
 * CORS response, which the render origin gives). Imports whose asset does not resolve, whose URL
 * is not allowed or whose hash is not valid are left out.
 */
export function importElements(
  imports: readonly FrameImport[],
  { resolveAsset, allowedOrigins }: ImportElementsOptions,
): string[] {
  if (!resolveAsset) return [];
  return sortedImports(imports).flatMap((entry) => {
    const integrity = sha256Integrity(entry.sha256);
    const url = resolveAsset({ kind: "id", id: entry.assetId });
    if (integrity === null || url === undefined || !allowed(url, allowedOrigins)) return [];
    const checked = `integrity="${integrity}" crossorigin="anonymous"`;
    const href = escapeHtmlAttribute(url);
    return entry.kind === "css"
      ? [`<link rel="stylesheet" href="${href}" ${checked}>`]
      : [`<script type="module" src="${href}" ${checked}></script>`];
  });
}
