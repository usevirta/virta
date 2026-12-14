/**
 * Content Security Policy for frame documents (14 · Security). The render origin and project
 * imports determine resource access. Pages may separately opt into embedding other documents.
 */

/** DNS host made only of CSP host-chars (letters, digits, `-`) separated by dots. */
const HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;

function parseOrigin(value: string, protocols: readonly string[]): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (!protocols.includes(url.protocol)) return null;
  if (url.username || url.password || url.search || url.hash || url.pathname !== "/") return null;
  // `URL` accepts `*`, `'`, `;` and other characters that would change the meaning of a CSP
  // source expression: only plain DNS names are allowed (no wildcards, no IP literals in brackets).
  if (!HOST.test(url.hostname)) return null;
  return `${url.protocol}//${url.hostname}${url.port ? `:${url.port}` : ""}`;
}

/**
 * Normalizes a domain declared by an import to a CSP origin (`https://host[:port]`), or `null`
 * when it is not a plain https origin. Wildcards, paths, credentials and non-https schemes are
 * rejected.
 */
export function normalizeImportOrigin(value: string): string | null {
  return parseOrigin(value, ["https:"]);
}

/**
 * Normalizes the render origin (`http(s)://host[:port]`; plain http is accepted for local
 * development). Throws on anything else: the value comes from configuration, not from users.
 */
export function normalizeRenderOrigin(value: string): string {
  // URL would silently discard dot segments and empty query or fragment delimiters.
  const origin = /^https?:\/\/[^/?#@\\\s]+\/?$/i.test(value.trim())
    ? parseOrigin(value, ["https:", "http:"])
    : null;
  if (origin === null) throw new Error(`Invalid render origin: ${value}`);
  return origin;
}

/** An origin of an import the workspace allows; `connect` also lets page code fetch from it. */
export interface ImportOriginGrant {
  /** Normalized origin. */
  origin: string;
  connect: boolean;
}

export interface FrameCspInput {
  /** Allow nested frames only on pages that explicitly opt in. */
  allowFrames?: boolean;
  /** Normalized render origin. */
  renderOrigin: string;
  /** Normalized import origins; deduplicated and sorted here for a stable output. */
  importOrigins: readonly string[];
  /**
   * Origins of the project's external imports that the workspace allowlist grants (M5-15): they
   * widen `style-src`, `img-src`, `font-src` and `media-src`, and `connect-src` only with
   * `connect`, never `script-src` (the bundles themselves come from the render origin).
   */
  importGrants?: readonly ImportOriginGrant[];
}

/** Shared by the frame shell's response header and the page's meta policy. */
export const NESTED_FRAME_SOURCES = "blob: data: https:";

/**
 * Builds the policy delivered through `<meta http-equiv="Content-Security-Policy">`.
 *
 * - Inline code is allowed with `'unsafe-inline'` rather than nonces: page HTML legitimately
 *   carries inline event handlers and `<script>` elements, which a nonce would block, and the
 *   frame runs in an opaque origin (sandbox without `allow-same-origin`) with nothing to steal.
 *   The policy confines network access, it is not an XSS defense for user-authored code.
 * - No `'unsafe-eval'`: the spec does not require it.
 * - `data:` and `blob:` are allowed for images and media and `data:` for fonts: they cannot
 *   carry data out of the frame.
 * - `frame-ancestors`, `report-uri` and `sandbox` are ignored in a meta policy and are not
 *   emitted; the iframe `sandbox` attribute is set by the host. A `srcdoc` document also inherits
 *   the embedding app's policy, so both apply.
 * - Only `frame-src` changes for pages that allow nested frames. No `child-src` here: it would
 *   also grant sources to workers. The shell header blocks workers explicitly.
 */
export function buildFrameCsp({
  renderOrigin,
  importOrigins,
  importGrants = [],
  allowFrames = false,
}: FrameCspInput): string {
  const sources = (extra: readonly string[]) =>
    [
      renderOrigin,
      ...[...new Set([...importOrigins, ...extra])].filter((o) => o !== renderOrigin).sort(),
    ].join(" ");
  const origins = sources([]);
  const assets = sources(importGrants.map((grant) => grant.origin));
  const connect = sources(
    importGrants.filter((grant) => grant.connect).map((grant) => grant.origin),
  );
  return [
    "default-src 'none'",
    `script-src ${origins} 'unsafe-inline'`,
    `style-src ${assets} 'unsafe-inline'`,
    `img-src ${assets} data: blob:`,
    `font-src ${assets} data:`,
    `media-src ${assets} data: blob:`,
    `connect-src ${connect}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    ...(allowFrames === true ? [`frame-src ${NESTED_FRAME_SOURCES}`] : []),
  ].join("; ");
}

/**
 * The editor's header bounds navigations of its direct frames, including those initiated by
 * page code (14 · Security). Ordinary pages load from `srcdoc`, which works even under
 * `frame-src 'none'`. They inherit this policy and can only tighten it with their own meta CSP.
 *
 * A page that allows nested frames instead starts at the render origin's frame shell. A URL
 * load gives the document its own response policy, so its meta CSP can allow nested frames
 * without granting those destinations to the editor's direct children. The host supplies the
 * composed document only for a shell load it initiated. A page navigating itself there gets
 * an empty shell. The sole source is the exact shell path (queries do not affect CSP matching),
 * never the whole render origin, which also serves assets. Without a shell URL only srcdoc works.
 *
 * - `child-src` repeats `frame-src` for browsers that only know the CSP Level 2 directive;
 *   `worker-src` keeps the editor's own workers (Monaco, formatting), served from its origin,
 *   which would otherwise fall back to `child-src`.
 * - Nothing else: a `srcdoc` document inherits this policy on top of its own (`buildFrameCsp`),
 *   so any further directive here would also constrain page code.
 */
export function editorCsp(frameShellUrl: string | null): string {
  const source = frameShellUrl ?? "'none'";
  return `frame-src ${source}; child-src ${source}; worker-src 'self'`;
}

export const EDITOR_CSP = editorCsp(null);

/**
 * Policy the web app's documents are served with: the editor policy, and no page of any other
 * origin may frame the app (clickjacking, for instance of the OAuth consent screen). Frames
 * loaded from `srcdoc` are not affected: `frame-ancestors` never applies to local URLs.
 * `X-Frame-Options: DENY` is sent next to it for browsers without `frame-ancestors`.
 */
export function appCsp(frameShellUrl: string | null): string {
  return `${editorCsp(frameShellUrl)}; frame-ancestors 'none'`;
}

export const APP_CSP = appCsp(null);
