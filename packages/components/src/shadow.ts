import { COMPONENT_STYLE_ATTRIBUTE, componentStyleSheet } from "./styles";
import type { DiagnosticReporter } from "./diagnostics";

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
