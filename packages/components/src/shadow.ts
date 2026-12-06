import { defaultTreeAdapter, html as htmlSpec } from "parse5";
import { COMPONENT_STYLE_ATTRIBUTE, componentStyleSheet, lightComponentCss } from "./styles";
import type { DiagnosticReporter } from "./diagnostics";
import type { DefaultTreeAdapterTypes } from "parse5";

/**
 * Shadow DOM encapsulation (07 · Rendering): the template renders in an open shadow root with
 * native `<slot>` elements, so the host's light children stay page nodes and the browser
 * assigns them. Component CSS lives in the shadow root; token custom properties still apply
 * because custom properties inherit across the shadow boundary.
 */

/** The host's shadow root, attached on first use (a declarative one is reused). */
export function ensureShadowRoot(
  host: HTMLElement,
  tag: string,
  report: DiagnosticReporter,
): ShadowRoot | null {
  if (host.shadowRoot) return host.shadowRoot;
  try {
    return host.attachShadow({ mode: "open" });
  } catch (error) {
    report({
      code: "shadow_unavailable",
      tag,
      message: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/**
 * Replaces the shadow root content with `nodes` and the component CSS: one constructable sheet
 * shared by every instance in the document, or a `<style>` where sheets cannot be constructed.
 * CSS installed in the root for light DOM components used inside it is kept.
 */
export function fillShadowRoot(
  root: ShadowRoot,
  component: { tag: string; css: string },
  nodes: readonly Node[],
): void {
  const css = component.css;
  const document = root.ownerDocument;
  const nested = Array.from(root.children).filter((child) =>
    child.matches(`style[${COMPONENT_STYLE_ATTRIBUTE}]`),
  );
  if (css.trim() === "") {
    root.replaceChildren(...nested, ...nodes);
    return;
  }
  const sheet = componentStyleSheet(document, component.tag, css);
  if (sheet) {
    root.adoptedStyleSheets = [
      sheet,
      ...root.adoptedStyleSheets.filter((other) => other !== sheet),
    ];
    root.replaceChildren(...nested, ...nodes);
    return;
  }
  const style = document.createElement("style");
  style.textContent = css;
  root.replaceChildren(style, ...nested, ...nodes);
}

type P5Node = DefaultTreeAdapterTypes.ChildNode;

/**
 * `<style>` text is serialized raw, and `</style` (any case) would end it. Its `<` becomes the
 * CSS escape `\3c`, read as `<` in strings and identifiers. An odd run of backslashes before it
 * was escaping the `<` itself, so one is dropped to keep the replacement an escape.
 */
function escapeStyleText(css: string): string {
  return css.replace(/(\\*)<(?=\/style)/gi, (_match, backslashes: string) => {
    const kept = backslashes.length % 2 === 1 ? backslashes.slice(1) : backslashes;
    return `${kept}\\3c `;
  });
}

/** Markup of a declarative shadow root and its `<style>`, besides the CSS text. */
const SHADOW_ROOT_MARKUP = 128;

const shadowCssLengths = new WeakMap<object, number>();
const lightCssTexts = new WeakMap<object, string>();

/**
 * Serialized characters a shadow DOM component's declarative root adds per instance (its markup
 * and escaped CSS), cached per compiled component.
 */
export function shadowRootLength(component: { css: string }): number {
  let length = shadowCssLengths.get(component);
  if (length === undefined) {
    length = SHADOW_ROOT_MARKUP + escapeStyleText(component.css).length;
    shadowCssLengths.set(component, length);
  }
  return length;
}

/** Escaped light DOM CSS of a component (`:host` rewritten), cached per compiled component. */
function lightStyleText(component: { tag: string; css: string }): string {
  let text = lightCssTexts.get(component);
  if (text === undefined) {
    text = escapeStyleText(lightComponentCss(component.tag, component.css));
    lightCssTexts.set(component, text);
  }
  return text;
}

/** Serialized characters of a light DOM component's `<style>` inside a declarative root. */
export function lightStyleLength(component: { tag: string; css: string }): number {
  return SHADOW_ROOT_MARKUP + component.tag.length + lightStyleText(component).length;
}

/**
 * Adds a light DOM component's CSS to a declarative shadow root, as `defineComponents` does in
 * a live shadow root: `<style data-virta-component="tag">` after the root's leading styles.
 */
export function addLightStyle(
  content: DefaultTreeAdapterTypes.DocumentFragment,
  component: { tag: string; css: string },
): void {
  const style = defaultTreeAdapter.createElement("style", htmlSpec.NS.HTML, [
    { name: COMPONENT_STYLE_ATTRIBUTE, value: component.tag },
  ]);
  defaultTreeAdapter.insertText(style, lightStyleText(component));
  let index = 0;
  while (index < content.childNodes.length && content.childNodes[index]!.nodeName === "style") {
    index++;
  }
  const next = content.childNodes[index];
  if (next) defaultTreeAdapter.insertBefore(content, style, next);
  else defaultTreeAdapter.appendChild(content, style);
}

/**
 * The HTML form of a shadow root: `<template shadowrootmode="open">` with the component CSS in a
 * `<style>` followed by the rendered template. Browsers attach it as the shadow root on parse.
 */
export function declarativeShadowRoot(
  css: string,
  nodes: readonly P5Node[],
): DefaultTreeAdapterTypes.Template {
  const template = defaultTreeAdapter.createElement("template", htmlSpec.NS.HTML, [
    { name: "shadowrootmode", value: "open" },
  ]) as DefaultTreeAdapterTypes.Template;
  const content = defaultTreeAdapter.createDocumentFragment();
  defaultTreeAdapter.setTemplateContent(template, content);
  if (css.trim() !== "") {
    const style = defaultTreeAdapter.createElement("style", htmlSpec.NS.HTML, []);
    defaultTreeAdapter.insertText(style, escapeStyleText(css));
    defaultTreeAdapter.appendChild(content, style);
  }
  for (const node of nodes) defaultTreeAdapter.appendChild(content, node);
  return template;
}
