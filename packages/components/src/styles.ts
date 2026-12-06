/**
 * Component CSS (07 · Rendering). Light DOM components share one `<style>` per component per
 * document (or one adopted sheet per shadow root they are used in); shadow DOM components adopt
 * one constructable stylesheet per component per document.
 * Only the functions touching a document need a browser; `lightComponentCss` is pure.
 */

/** Marks the `<style>` holding a light DOM component's CSS; the value is the tag. */
export const COMPONENT_STYLE_ATTRIBUTE = "data-virta-component";

function isIdentChar(char: string | undefined): boolean {
  return char !== undefined && /[A-Za-z0-9_\-\u0080-￿]/.test(char);
}

/** Index just after a quoted string starting at `start` (or the end of the line/input). */
function skipString(css: string, start: number): number {
  const quote = css[start];
  let i = start + 1;
  while (i < css.length) {
    const char = css[i];
    if (char === "\\") i += 2;
    else if (char === quote || char === "\n") return i + 1;
    else i++;
  }
  return css.length;
}

function skipComment(css: string, start: number): number {
  const end = css.indexOf("*/", start + 2);
  return end === -1 ? css.length : end + 2;
}

/** Index of the `)` closing the `(` at `open`, or -1. */
function closingParen(css: string, open: number): number {
  let depth = 0;
  let i = open;
  while (i < css.length) {
    const char = css[i];
    if (char === "\\") {
      i += 2;
      continue;
    }
    if (char === '"' || char === "'") {
      i = skipString(css, i);
      continue;
    }
    if (char === "/" && css[i + 1] === "*") {
      i = skipComment(css, i);
      continue;
    }
    if (char === "(") depth++;
    else if (char === ")" && --depth === 0) return i;
    i++;
  }
  return -1;
}

/**
 * CSS of a light DOM component: `:host` selectors are rewritten to the tag (`:host` → `tag`,
 * `:host(sel)` → `tag:is(sel)`), so variant rules written either as `:host([size=lg])` or as
 * `v-button[size=lg]` work, and a component can switch encapsulation without rewriting its CSS.
 * Strings, comments and escapes are left untouched; `:host-context()` has no light equivalent.
 */
export function lightComponentCss(tag: string, css: string): string {
  let out = "";
  let i = 0;
  while (i < css.length) {
    const char = css[i];
    if (char === "\\") {
      out += css.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (char === '"' || char === "'") {
      const end = skipString(css, i);
      out += css.slice(i, end);
      i = end;
      continue;
    }
    if (char === "/" && css[i + 1] === "*") {
      const end = skipComment(css, i);
      out += css.slice(i, end);
      i = end;
      continue;
    }
    if (char === ":" && css.slice(i, i + 5).toLowerCase() === ":host" && !isIdentChar(css[i + 5])) {
      if (css[i + 5] === "(") {
        const close = closingParen(css, i + 5);
        if (close !== -1) {
          out += `${tag}:is(${css.slice(i + 6, close)})`;
          i = close + 1;
          continue;
        }
      }
      out += tag;
      i += 5;
      continue;
    }
    out += char;
    i++;
  }
  return out;
}

const installed = new WeakMap<Node, Set<string>>();

/**
 * Adds a light DOM component's CSS once per tree holding instances: the document, or a shadow
 * root (a light component used inside a shadow DOM component), since document CSS cannot reach
 * into a shadow tree. In the document the `<style>` goes before the first page stylesheet (after
 * earlier component sheets), so library, Tailwind and page CSS override component CSS at equal
 * specificity; a `<style>` already present for the tag (composed into the document) is reused.
 * In a shadow root the CSS is an adopted sheet shared by every root.
 */
export function installLightStyles(host: Element, tag: string, css: string): void {
  const root = host.getRootNode();
  const isShadow = root !== host.ownerDocument && "host" in root;
  if (!isShadow && root !== host.ownerDocument) return;
  let tags = installed.get(root);
  if (!tags) {
    tags = new Set();
    installed.set(root, tags);
  }
  if (tags.has(tag)) return;
  tags.add(tag);
  if (css.trim() === "") return;
  const document = host.ownerDocument;
  const light = lightComponentCss(tag, css);
  if (isShadow) {
    const shadow = root as ShadowRoot;
    const sheet = componentStyleSheet(document, `light:${tag}`, light);
    if (sheet) {
      shadow.adoptedStyleSheets = [...shadow.adoptedStyleSheets, sheet];
      return;
    }
    shadow.prepend(componentStyleElement(document, tag, light));
    return;
  }
  const parent = document.head ?? document.documentElement;
  if (parent.querySelector(`style[${COMPONENT_STYLE_ATTRIBUTE}="${tag}"]`)) return;
  const style = componentStyleElement(document, tag, light);
  const previous = parent.querySelectorAll(`style[${COMPONENT_STYLE_ATTRIBUTE}]`);
  const last = previous[previous.length - 1];
  if (last) last.after(style);
  else parent.insertBefore(style, parent.querySelector("style, link[rel~='stylesheet']"));
}

function componentStyleElement(document: Document, tag: string, css: string): HTMLStyleElement {
  const style = document.createElement("style");
  style.setAttribute(COMPONENT_STYLE_ATTRIBUTE, tag);
  style.textContent = css;
  return style;
}

const sheets = new WeakMap<Document, Map<string, CSSStyleSheet>>();

/**
 * A constructable stylesheet cached per document under `key` (a component tag), shared by all
 * the shadow roots adopting it; `null` when the document cannot construct sheets.
 */
export function componentStyleSheet(
  document: Document,
  key: string,
  css: string,
): CSSStyleSheet | null {
  const view = document.defaultView;
  if (!view || typeof view.CSSStyleSheet !== "function") return null;
  let byTag = sheets.get(document);
  if (!byTag) {
    byTag = new Map();
    sheets.set(document, byTag);
  }
  let sheet = byTag.get(key);
  if (!sheet) {
    // Constructed in the document's own realm: a sheet can only be adopted there.
    sheet = new view.CSSStyleSheet();
    sheet.replaceSync(css);
    byTag.set(key, sheet);
  }
  return sheet;
}
