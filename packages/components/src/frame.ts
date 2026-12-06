import { defineComponents } from "./define";
import { ComponentDefinition } from "./definition";
import { COMPONENT_STYLE_ATTRIBUTE, lightComponentCss } from "./styles";
import type { SetupHook } from "./define";

/*
 * Entry of the engine bundle composed into frame documents (`@virta/render` components scripts):
 * it defines the global those scripts call in the frame's own window. Each component `js` first
 * registers its setup hook with `VirtaComponents.setup(tag, hook)`, then
 * `VirtaComponents.define(definitions)` defines the elements with those hooks. Invalid definitions
 * are left out by the engine; the component editor reports them.
 */

const setup: Record<string, SetupHook> = {};

/**
 * Light DOM component CSS goes right after the defining script, which composition places after
 * reset, tokens, library and Tailwind sheets and before the page sheets (03 · Rendering); the
 * engine reuses a `<style>` already present for a tag instead of adding its own.
 */
function placeLightStyles(definitions: readonly unknown[]): void {
  let anchor: Element | null = document.currentScript;
  if (!anchor?.parentNode) return;
  const tags = new Set<string>();
  for (const definition of definitions) {
    const parsed = ComponentDefinition.safeParse(definition);
    if (!parsed.success) continue;
    const component = parsed.data;
    if (tags.has(component.tag)) continue;
    tags.add(component.tag);
    if (component.encapsulation !== "light" || component.css.trim() === "") continue;
    const style = document.createElement("style");
    style.setAttribute(COMPONENT_STYLE_ATTRIBUTE, component.tag);
    style.textContent = lightComponentCss(component.tag, component.css);
    anchor.after(style);
    anchor = style;
  }
}

const api = {
  setup(tag: string, hook: SetupHook): void {
    setup[tag] = hook;
  },
  define(definitions: readonly unknown[]): void {
    placeLightStyles(definitions);
    defineComponents(definitions, { setup });
  },
};

(globalThis as { VirtaComponents?: typeof api }).VirtaComponents = api;
