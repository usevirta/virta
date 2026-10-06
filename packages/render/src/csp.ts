/**
 * Content Security Policy for frame documents (14 · Security): user code may reach the network
 * only through the render origin and the domains declared by the project imports.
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
  const origin = parseOrigin(value, ["https:", "http:"]);
  if (origin === null) throw new Error(`Invalid render origin: ${value}`);
  return origin;
}

export interface FrameCspInput {
  /** Normalized render origin. */
  renderOrigin: string;
  /** Normalized import origins; deduplicated and sorted here for a stable output. */
  importOrigins: readonly string[];
}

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
 */
export function buildFrameCsp({ renderOrigin, importOrigins }: FrameCspInput): string {
  const origins = [
    renderOrigin,
    ...[...new Set(importOrigins)].filter((o) => o !== renderOrigin).sort(),
  ].join(" ");
  return [
    "default-src 'none'",
    `script-src ${origins} 'unsafe-inline'`,
    `style-src ${origins} 'unsafe-inline'`,
    `img-src ${origins} data: blob:`,
    `font-src ${origins} data:`,
    `media-src ${origins} data: blob:`,
    `connect-src ${origins}`,
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}
