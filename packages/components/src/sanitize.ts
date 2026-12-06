/**
 * Attribute safety rules shared by template compilation and prop interpolation. Pure functions,
 * identical in browsers and Node.
 */

/**
 * Attribute names kept in templates: an ASCII letter, `_` or `:` first, then letters, digits and
 * `_ . : -`. Anything else is dropped so every backend (DOM `setAttribute`, HTML serializer)
 * accepts the same set.
 */
const ATTRIBUTE_NAME = /^[A-Za-z_:][A-Za-z0-9_.:-]*$/;

export function isAllowedAttributeName(name: string): boolean {
  // `srcdoc` is a whole nested HTML document that no template rule could sanitize.
  return (
    ATTRIBUTE_NAME.test(name) && !isEventHandlerAttribute(name) && name.toLowerCase() !== "srcdoc"
  );
}

/** Inline event handlers run code; component behavior goes in the component `js` instead. */
export function isEventHandlerAttribute(name: string): boolean {
  return /^on/i.test(name);
}

/** Attributes whose value is a single URL. `xlink:href` is the legacy SVG form. */
const URL_ATTRIBUTES: ReadonlySet<string> = new Set([
  "action",
  "background",
  "cite",
  "codebase",
  "data",
  "formaction",
  "href",
  "icon",
  "longdesc",
  "manifest",
  "poster",
  "src",
  "xlink:href",
]);

/** Attributes holding several URLs: comma-separated candidates or space-separated URLs. */
const URL_LIST_ATTRIBUTES: ReadonlySet<string> = new Set([
  "srcset",
  "imagesrcset",
  "ping",
  "archive",
]);

export type AttributeKind = "url" | "url-list" | "style" | "plain";

export function attributeKind(name: string): AttributeKind {
  const lower = name.toLowerCase();
  if (URL_ATTRIBUTES.has(lower)) return "url";
  if (URL_LIST_ATTRIBUTES.has(lower)) return "url-list";
  if (lower === "style") return "style";
  return "plain";
}

const ALLOWED_SCHEMES: ReadonlySet<string> = new Set(["http", "https", "mailto", "tel", "asset"]);
const SAFE_DATA_URL = /^data:image\/(?:png|gif|jpeg|webp|avif)[;,]/i;

/**
 * Whether a URL may appear in an attribute: relative URLs, fragments, `http(s)`, `mailto`, `tel`,
 * `asset://` and raster `data:image` URLs. Browsers ignore ASCII tab/newline anywhere and C0
 * controls or spaces around the value, so those are removed before reading the scheme.
 */
export function isSafeUrl(value: string): boolean {
  let compact = "";
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code > 0x20 && code !== 0x7f) compact += value[i];
  }
  const scheme = /^([A-Za-z][A-Za-z0-9+.-]*):/.exec(compact);
  if (!scheme) return true;
  const name = scheme[1]!.toLowerCase();
  if (name === "data") return SAFE_DATA_URL.test(compact);
  return ALLOWED_SCHEMES.has(name);
}

/** `srcset`/`imagesrcset` (`url descriptor, ...`), `ping` and `archive` (space-separated). */
export function isSafeUrlList(name: string, value: string): boolean {
  const lower = name.toLowerCase();
  if (lower === "ping" || lower === "archive") {
    return value.split(/\s+/).every((url) => url === "" || isSafeUrl(url));
  }
  return value.split(",").every((candidate) => {
    const url = candidate.trim().split(/\s+/)[0] ?? "";
    return url === "" || isSafeUrl(url);
  });
}

/**
 * A prop value placed inside a `style` attribute must stay one declaration value: no
 * declaration or block breaks, no quotes or escapes, no comments, no resource loads.
 */
const UNSAFE_STYLE_VALUE = /[;{}<>"'\\@]|\/\*|url\s*\(|image-set\s*\(|expression\s*\(/i;

export function isSafeStyleValue(value: string): boolean {
  return !UNSAFE_STYLE_VALUE.test(value);
}

/**
 * Decodes CSS escapes (`\75 rl`, `\u`) and drops comments, so checks see what the CSS parser
 * will read.
 */
function decodeCss(value: string): string {
  const unescaped = value.replace(
    /\\(?:([0-9a-fA-F]{1,6})[ \t\n\f\r]?|(\r\n|[\n\f\r])|([\s\S]))/g,
    (_match, hex: string | undefined, newline: string | undefined, char: string | undefined) => {
      if (hex !== undefined) {
        const code = Number.parseInt(hex, 16);
        return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)
          ? "\ufffd"
          : String.fromCodePoint(code);
      }
      if (newline !== undefined) return "";
      return char ?? "";
    },
  );
  return unescaped.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, "");
}

/** Functions and rules that load resources or run code from CSS. */
const RESOURCE_CSS =
  /(?:url|src|image|image-set|cross-fade|element|expression)\s*\(|@import|javascript:|-moz-binding|behavior\s*:/i;

/**
 * Whether a whole `style` attribute value built with prop values is safe: after decoding
 * escapes and removing comments it must not load resources or run code.
 */
export function isSafeStyleAttribute(value: string): boolean {
  return !RESOURCE_CSS.test(decodeCss(value));
}
