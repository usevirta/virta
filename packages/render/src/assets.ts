import { cssString } from "./escape";
import { rewriteHtml } from "./html";
import type { FrameComponentDefinition } from "./components";
import type { Page } from "@virta/schema";

/** Target of an `asset://` reference: an asset id or a project alias (`asset://@logo`, 09). */
export type AssetReference = { kind: "id"; id: string } | { kind: "alias"; alias: string };

/**
 * Resolves an asset reference to the URL written into the composed document (a signed render
 * origin URL in the editor, a relative path in exports). `undefined` leaves the reference as is.
 */
export type AssetResolver = (reference: AssetReference) => string | undefined;

/** `asset://` followed by an id or `@alias` made of URL-safe characters. */
const ASSET_URL = /^asset:\/\/(@?)([A-Za-z0-9_-]+)(#[^\s]*)?$/i;

/**
 * Resolves a whole URL value (`asset://id`, optionally with a `#fragment` kept for SVG sprites).
 * Returns `undefined` when the value is not an asset reference or the resolver declines it.
 */
export function resolveAssetUrl(value: string, resolve: AssetResolver): string | undefined {
  const match = ASSET_URL.exec(value);
  if (!match) return undefined;
  const [, at, name, fragment] = match;
  const resolved = resolve(at ? { kind: "alias", alias: name! } : { kind: "id", id: name! });
  return resolved === undefined ? undefined : resolved + (fragment ?? "");
}

/** HTML URL attributes are stripped of leading and trailing ASCII whitespace before use. */
const HTML_SPACE = /^[\t\n\f\r ]+|[\t\n\f\r ]+$/g;

/** Rewrites a single-URL attribute value (`src`, `href`, `poster`, `data`, meta `content`). */
export function rewriteUrlValue(value: string, resolve: AssetResolver): string {
  return resolveAssetUrl(value.replace(HTML_SPACE, ""), resolve) ?? value;
}

function isHtmlSpace(c: string | undefined): boolean {
  return c === " " || c === "\t" || c === "\n" || c === "\f" || c === "\r";
}

/**
 * Rewrites the image candidate URLs of a `srcset` value, following the candidate splitting of
 * the HTML "parse a srcset attribute" algorithm: URLs are runs of non-space characters with
 * trailing commas removed, descriptors run to the next comma outside parentheses.
 */
export function rewriteSrcset(value: string, resolve: AssetResolver): string {
  let out = "";
  let cursor = 0;
  let i = 0;
  const n = value.length;
  while (i < n) {
    while (i < n && (isHtmlSpace(value[i]) || value[i] === ",")) i++;
    if (i >= n) break;
    const start = i;
    while (i < n && !isHtmlSpace(value[i])) i++;
    let end = i;
    while (end > start && value[end - 1] === ",") end--;
    const resolved = resolveAssetUrl(value.slice(start, end), resolve);
    if (resolved !== undefined) {
      out += value.slice(cursor, start) + resolved;
      cursor = end;
    }
    if (end < i) continue;
    let depth = 0;
    while (i < n) {
      const c = value[i];
      if (c === "(") depth++;
      else if (c === ")") depth = Math.max(0, depth - 1);
      else if (c === "," && depth === 0) break;
      i++;
    }
  }
  return out + value.slice(cursor);
}

function isIdentChar(c: string | undefined): boolean {
  if (c === undefined) return false;
  const code = c.charCodeAt(0);
  return (
    (code >= 0x61 && code <= 0x7a) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x30 && code <= 0x39) ||
    c === "-" ||
    c === "_" ||
    code >= 0x80
  );
}

/** Content end and token end of the CSS string token whose opening quote is at `start`. */
function stringEnd(css: string, start: number): { contentEnd: number; end: number } {
  const quote = css[start];
  let i = start + 1;
  while (i < css.length) {
    const c = css[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === quote) return { contentEnd: i, end: i + 1 };
    // A newline ends the string as a bad-string token.
    if (c === "\n" || c === "\r" || c === "\f") return { contentEnd: i, end: i };
    i++;
  }
  return { contentEnd: css.length, end: css.length };
}

/**
 * Rewrites `asset://` references in CSS with a small tokenizer that follows CSS Syntax for
 * comments, strings, escapes and identifiers:
 * - unquoted `url(asset://…)` tokens;
 * - string tokens whose whole content is an asset reference, which covers `url("…")`,
 *   `@import "…"` and `image-set("…")`.
 * References written with CSS escapes are not recognized. Rewritten URLs are emitted as escaped
 * double-quoted strings.
 */
export function rewriteCssAssets(css: string, resolve: AssetResolver): string {
  let out = "";
  let cursor = 0;
  let i = 0;
  const n = css.length;
  const replace = (start: number, end: number, text: string) => {
    out += css.slice(cursor, start) + text;
    cursor = end;
  };
  while (i < n) {
    const c = css[i];
    if (c === "/" && css[i + 1] === "*") {
      const close = css.indexOf("*/", i + 2);
      i = close === -1 ? n : close + 2;
      continue;
    }
    if (c === '"' || c === "'") {
      const { contentEnd, end } = stringEnd(css, i);
      const resolved = resolveAssetUrl(css.slice(i + 1, contentEnd), resolve);
      if (resolved !== undefined && end === contentEnd + 1) replace(i, end, cssString(resolved));
      i = Math.max(end, i + 1);
      continue;
    }
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (!isIdentChar(c)) {
      i++;
      continue;
    }
    const identStart = i;
    while (i < n && (isIdentChar(css[i]) || css[i] === "\\")) i += css[i] === "\\" ? 2 : 1;
    if (css.slice(identStart, i).toLowerCase() !== "url" || css[i] !== "(") continue;
    let j = i + 1;
    while (j < n && isHtmlSpace(css[j])) j++;
    // `url(` followed by a quote is a function; its string argument is handled as a string.
    if (css[j] === '"' || css[j] === "'") continue;
    const contentStart = j;
    while (j < n && css[j] !== ")") j += css[j] === "\\" ? 2 : 1;
    if (j >= n) break;
    const resolved = resolveAssetUrl(css.slice(contentStart, j).replace(HTML_SPACE, ""), resolve);
    if (resolved !== undefined) replace(identStart, j + 1, `url(${cssString(resolved)})`);
    i = j + 1;
  }
  return out + css.slice(cursor);
}

/** The text a reference is written with after `asset://`: the id, or `@alias`. */
export function assetRefKey(reference: AssetReference): string {
  return reference.kind === "id" ? reference.id : `@${reference.alias}`;
}

/** The parts of a frame document that may reference assets; the text is never modified. */
export type AssetSources = {
  /** Page markup: URL attributes (`src`, `srcset`, `href`, `poster`, `data`), `style` attributes and `<style>` elements. */
  html?: string;
  /** Style sheets: `url()`, `@import` and `image-set()` strings. */
  css?: readonly string[];
  /** Page meta tags whose content is an asset reference (`og:image`). */
  meta?: Page["meta"];
  /** Component definitions the page uses: their templates, slot defaults and CSS. */
  components?: readonly FrameComponentDefinition[];
};

/**
 * A copy of a component definition with the references of its template, slot defaults and CSS
 * resolved; the definition itself is left as is.
 */
export function rewriteComponentAssets<D extends FrameComponentDefinition>(
  definition: D,
  resolve: AssetResolver,
): D {
  const html = (text: string) => rewriteHtml(text, { stripVids: false, resolveAsset: resolve });
  return {
    ...definition,
    template: html(definition.template),
    slots: definition.slots.map((slot) =>
      slot.default === undefined ? slot : { ...slot, default: html(slot.default) },
    ),
    ...(definition.css === undefined ? {} : { css: rewriteCssAssets(definition.css, resolve) }),
  };
}

/** Runs every rewriter over `sources` with `resolve`, which sees each reference in turn. */
function rewriteSources(sources: AssetSources, resolve: AssetResolver): AssetSources {
  const out: AssetSources = {};
  if (sources.html !== undefined) {
    out.html = rewriteHtml(sources.html, { stripVids: false, resolveAsset: resolve });
  }
  if (sources.css !== undefined) out.css = sources.css.map((css) => rewriteCssAssets(css, resolve));
  if (sources.meta !== undefined) {
    out.meta = {
      ...sources.meta,
      tags: sources.meta.tags.map((tag) => ({
        ...tag,
        content: rewriteUrlValue(tag.content, resolve),
      })),
    };
  }
  if (sources.components !== undefined) {
    out.components = sources.components.map((definition) =>
      rewriteComponentAssets(definition, resolve),
    );
  }
  return out;
}

function distinct(references: AssetReference[]): AssetReference[] {
  const seen = new Map<string, AssetReference>();
  for (const reference of references) seen.set(assetRefKey(reference), reference);
  return [...seen.values()];
}

/**
 * Every distinct `asset://<id>` and `asset://@<alias>` reference of `sources`, in the positions
 * `rewriteAssetRefs` rewrites (it is the same walk).
 */
export function collectAssetRefs(sources: AssetSources): AssetReference[] {
  const found: AssetReference[] = [];
  rewriteSources(sources, (reference) => {
    found.push(reference);
    return undefined;
  });
  return distinct(found);
}

/**
 * Copies of `sources` with each reference replaced by its URL in `urls` (keyed by `assetRefKey`).
 * References without a URL are left as written and reported in `unresolved`.
 */
export function rewriteAssetRefs(
  sources: AssetSources,
  urls: ReadonlyMap<string, string>,
): { sources: AssetSources; unresolved: AssetReference[] } {
  const unresolved: AssetReference[] = [];
  const rewritten = rewriteSources(sources, (reference) => {
    const url = urls.get(assetRefKey(reference));
    if (url === undefined) unresolved.push(reference);
    return url;
  });
  return { sources: rewritten, unresolved: distinct(unresolved) };
}
