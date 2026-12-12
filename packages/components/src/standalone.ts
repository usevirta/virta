import { defineComponents, type SetupHook } from "./define";
import { COMPONENT_STYLE_ATTRIBUTE } from "./styles";
import type { ComponentDefinition } from "./definition";

/** Exported modules register directly in their own realm, without a frame global. */
export function register(definition: ComponentDefinition, stylesheet: string, setup?: SetupHook) {
  const { tag, encapsulation, css } = definition;
  if (customElements.get(tag)) return;
  if (encapsulation === "light" && css.trim()) {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = stylesheet;
    link.setAttribute(COMPONENT_STYLE_ATTRIBUTE, tag);
    const anchor = document.head.querySelector(
      'script[type="module"][src$="/components/index.js"]',
    );
    document.head.insertBefore(link, anchor);
  }
  defineComponents([definition], { markers: false, setup: setup ? { [tag]: setup } : {} });
}
