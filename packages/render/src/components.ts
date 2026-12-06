import { escapeScriptContent } from "./escape";
import type { Component, ComponentSource } from "@virta/schema";

/*
 * Components in frame documents (07 · Rendering, 03 · Rendering). The editor passes the components
 * available to the project; only those the page uses, directly or through the templates of other
 * used components, are serialized into the document, after the `@virta/components` engine. They go
 * in classic scripts in `<head>`, so the custom elements are defined before the body is parsed:
 * the engine, then one script per component `js` registering its setup hook (a syntax error in one
 * loses only that hook), then the definitions.
 *
 * A component `js` is the body of its setup hook, `function (element, context)`: `element` is the
 * expanded and connected instance host, `context.root` the tree its internals live in (the host,
 * or its shadow root). It may return a cleanup function, run when the host is disconnected.
 *
 * Order of the steps that change what a frame shows:
 * 1. Composition: the dataset fills the `{{key}}` placeholders of the page `html` only. Component
 *    templates are serialized as written: their `{{prop}}` placeholders belong to the engine.
 * 2. In the frame: the component scripts define the elements while the head is parsed, then the
 *    instances in the (dataset-filled) page expand at `DOMContentLoaded`, with prop values taken
 *    from their attributes, and their setup hooks run.
 * 3. After `DOMContentLoaded`: the runtime replays the snapshot (`data-virta-snapshot` on
 *    `<html>`), so its actions can target component internals by their derived vids.
 */

/** What the engine needs of one component: its library metadata plus its template, css and js. */
export type FrameComponentDefinition = Pick<Component, "tag" | "props" | "slots"> &
  Partial<Pick<Component, "variants" | "encapsulation">> &
  Pick<ComponentSource, "template"> &
  Partial<Pick<ComponentSource, "css" | "js">>;

/** The global the engine bundle defines (`packages/components/src/frame.ts`). */
export const COMPONENT_ENGINE_GLOBAL = "VirtaComponents";

/** Names shaped like custom element tags (lowercase, at least one hyphen), as written anywhere. */
const TAG_LIKE = /[a-z][a-z0-9]*(?:-[a-z0-9]+)+/g;

/**
 * Names shaped like custom element tags found in `texts` (tag names are case-insensitive). Any
 * occurrence counts, in markup or in script (`document.createElement("v-badge")`): including a
 * component the page does not render costs a definition, leaving one out breaks the page.
 */
export function componentTagNames(texts: readonly string[]): Set<string> {
  const names = new Set<string>();
  for (const text of texts)
    for (const match of text.toLowerCase().matchAll(TAG_LIKE)) {
      names.add(match[0]);
    }
  return names;
}

/** Text of a definition in which it can use other components: template, slot defaults and js. */
const ownTexts = (definition: FrameComponentDefinition) => [
  definition.template,
  ...(definition.js === undefined ? [] : [definition.js]),
  ...definition.slots.flatMap((slot) => (slot.default === undefined ? [] : [slot.default])),
];

/**
 * The definitions a page uses: those whose tag appears in `pageTexts` (the page `html` and `js`),
 * then, transitively, those whose tag appears in the template, slot defaults or js of a used one. They
 * keep the order of `definitions`; for a tag defined twice the first wins, as in the engine.
 */
export function usedComponentDefinitions<D extends FrameComponentDefinition>(
  definitions: readonly D[],
  pageTexts: readonly string[],
): D[] {
  const byTag = new Map<string, D>();
  for (const definition of definitions) {
    if (!byTag.has(definition.tag)) byTag.set(definition.tag, definition);
  }
  const used = new Set<string>();
  const queue = [...componentTagNames(pageTexts)];
  for (let tag = queue.pop(); tag !== undefined; tag = queue.pop()) {
    const definition = byTag.get(tag);
    if (!definition || used.has(tag)) continue;
    used.add(tag);
    queue.push(...componentTagNames(ownTexts(definition)));
  }
  return [...byTag.values()].filter((definition) => used.has(definition.tag));
}

/**
 * Only the fields the engine validates, so editor-only metadata never reaches the frame; the `js`
 * travels as a setup hook instead.
 */
const serializable = (definition: FrameComponentDefinition): FrameComponentDefinition => ({
  tag: definition.tag,
  props: definition.props,
  slots: definition.slots,
  ...(definition.variants === undefined ? {} : { variants: definition.variants }),
  ...(definition.encapsulation === undefined ? {} : { encapsulation: definition.encapsulation }),
  template: definition.template,
  ...(definition.css === undefined ? {} : { css: definition.css }),
});

export type ComponentScriptInput = {
  /** The engine bundle: a classic script defining `VirtaComponents`. */
  engine: string;
  /** Components available to the project (project library and linked library versions). */
  definitions: readonly FrameComponentDefinition[];
  /** Page `html` and `js`, where the used tags are looked for. */
  pageTexts: readonly string[];
};

const script = (code: string) => `<script>${escapeScriptContent(code)}</script>`;

/**
 * The `<script>` elements defining the components the page uses (engine, setup hooks, then the
 * definitions as JSON); an empty string when the page uses none.
 */
export function componentScriptElement({
  engine,
  definitions,
  pageTexts,
}: ComponentScriptInput): string {
  const used = usedComponentDefinitions(definitions, pageTexts);
  if (used.length === 0) return "";
  const hooks = used.flatMap(({ tag, js }) =>
    js === undefined || js.trim() === ""
      ? []
      : [
          script(
            `${COMPONENT_ENGINE_GLOBAL}.setup(${JSON.stringify(tag)}, function (element, context) {\n${js}\n});`,
          ),
        ],
  );
  const json = JSON.stringify(used.map(serializable));
  return [script(engine), ...hooks, script(`${COMPONENT_ENGINE_GLOBAL}.define(${json});`)].join("");
}
