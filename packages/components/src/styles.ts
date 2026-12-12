import { lightComponentCss } from "./light-css";

export { lightComponentCss };

/**
 * Component CSS (07 · Rendering). Light DOM components share one `<style>` per component per
 * document (or one adopted sheet per shadow root they are used in); shadow DOM components adopt
 * one constructable stylesheet per component per document.
 * Only the functions touching a document need a browser; `lightComponentCss` is pure.
 */

/** Marks the `<style>` holding a light DOM component's CSS; the value is the tag. */
export const COMPONENT_STYLE_ATTRIBUTE = "data-virta-component";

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
  if (
    parent.querySelector(
      `:is(style, link[rel="stylesheet"])[${COMPONENT_STYLE_ATTRIBUTE}="${tag}"]`,
    )
  )
    return;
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
