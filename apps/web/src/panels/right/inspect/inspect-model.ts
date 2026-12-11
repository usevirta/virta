import { locate } from "@virta/render/html-ops";
import { MANAGED_CLASS_PREFIX } from "@virta/render/managed-css";
import { VID_ATTRIBUTE } from "@virta/schema/vid";
import type { InspectedProperty } from "../../../editor/visual/inspected";

/*
 * What the Inspect tab shows of the selected element (04 · Inspect), as pure functions of the page
 * source and of what the runtime measured: grouped computed CSS, the managed declarations not bound
 * to a token, the HTML snippet from the source and the component the element comes from.
 */

export type InspectGroup = {
  id: "layout" | "size" | "spacing" | "appearance" | "typography";
  properties: readonly InspectedProperty[];
};

/** Computed properties by group, in the order the Design tab sections use. */
export const INSPECT_GROUPS: readonly InspectGroup[] = [
  {
    id: "layout",
    properties: [
      "display",
      "position",
      "flex-direction",
      "flex-wrap",
      "justify-content",
      "align-items",
      "align-content",
      "row-gap",
      "column-gap",
      "grid-template-columns",
      "grid-template-rows",
      "grid-auto-flow",
    ],
  },
  {
    id: "size",
    properties: [
      "box-sizing",
      "width",
      "height",
      "min-width",
      "max-width",
      "min-height",
      "max-height",
      "flex-grow",
      "flex-shrink",
      "flex-basis",
      "align-self",
    ],
  },
  {
    id: "spacing",
    properties: [
      "padding-top",
      "padding-right",
      "padding-bottom",
      "padding-left",
      "margin-top",
      "margin-right",
      "margin-bottom",
      "margin-left",
    ],
  },
  {
    id: "appearance",
    properties: [
      "background-color",
      "background-image",
      "border-top-width",
      "border-right-width",
      "border-bottom-width",
      "border-left-width",
      "border-top-style",
      "border-right-style",
      "border-bottom-style",
      "border-left-style",
      "border-top-color",
      "border-right-color",
      "border-bottom-color",
      "border-left-color",
      "border-top-left-radius",
      "border-top-right-radius",
      "border-bottom-right-radius",
      "border-bottom-left-radius",
      "opacity",
      "box-shadow",
    ],
  },
  {
    id: "typography",
    properties: [
      "font-family",
      "font-size",
      "font-weight",
      "font-style",
      "line-height",
      "letter-spacing",
      "text-align",
      "text-transform",
      "text-decoration-line",
      "color",
    ],
  },
];

const VAR_REFERENCE = /var\(\s*(--[\w-]+)/g;

/** Custom properties a CSS value references through `var()`, in order, without repeats. */
export function tokensIn(value: string): string[] {
  return [...new Set([...value.matchAll(VAR_REFERENCE)].map((match) => match[1]!))];
}

/**
 * Properties whose value is a design decision a token could carry: colors, type, spacing, radii,
 * shadows. Layout keywords (display, flex direction) are never flagged.
 */
const BINDABLE =
  /^(?:color|background(?:-color)?|(?:border|outline)(?:-(?:top|right|bottom|left))?(?:-color)?|border(?:-(?:top|bottom)-(?:left|right))?-radius|font|font-(?:family|size|weight)|line-height|letter-spacing|(?:padding|margin)(?:-(?:top|right|bottom|left|block|inline)(?:-(?:start|end))?)?|(?:row-|column-)?gap|(?:box|text)-shadow|fill|stroke)$/;

/** Values that are not a design decision: keywords and zero. */
const NEUTRAL =
  /^(?:inherit|initial|unset|revert|revert-layer|auto|none|normal|transparent|currentcolor|0|0px)$/i;

/**
 * The managed declarations (property → value, `readDeclarations`) holding a literal where a token
 * could be used: flagged "not bound to a token" (04 · Inspect). `!important` is ignored.
 */
export function unboundDeclarations(declarations: Readonly<Record<string, string>>): Set<string> {
  const flagged = new Set<string>();
  for (const [property, raw] of Object.entries(declarations)) {
    const value = raw.replace(/\s*!important\s*$/i, "").trim();
    if (!BINDABLE.test(property) || value === "" || NEUTRAL.test(value)) continue;
    if (tokensIn(value).length === 0) flagged.add(property);
  }
  return flagged;
}

/** The shorthand a longhand is often written through (`padding` for `padding-top`). */
function shorthandOf(property: string): string | null {
  if (/^padding-/.test(property)) return "padding";
  if (/^margin-/.test(property)) return "margin";
  if (/^border-.*-radius$/.test(property)) return "border-radius";
  if (/^border-(?:top|right|bottom|left)-(?:width|style|color)$/.test(property)) {
    return `border-${property.split("-").at(-1)!}`;
  }
  if (property === "row-gap" || property === "column-gap") return "gap";
  if (property === "background-color" || property === "background-image") return "background";
  if (/^flex-(?:grow|shrink|basis)$/.test(property)) return "flex";
  if (property === "text-decoration-line") return "text-decoration";
  return null;
}

/** The managed declaration that sets `property`, directly or through its shorthand. */
export function declarationOf(
  property: string,
  declarations: Readonly<Record<string, string>>,
): { property: string; value: string } | null {
  if (declarations[property] !== undefined) return { property, value: declarations[property] };
  const shorthand = shorthandOf(property);
  if (shorthand !== null && declarations[shorthand] !== undefined) {
    return { property: shorthand, value: declarations[shorthand] };
  }
  if (shorthand?.startsWith("border-") && declarations.border !== undefined) {
    return { property: "border", value: declarations.border };
  }
  return null;
}

/** Computed values that only restate the default; hidden unless the element declares them. */
const DEFAULT_VALUE = /^(?:0px|none|normal|auto|static|visible|rgba\(0, 0, 0, 0\))$/;

/** Initial values of properties whose default is not one of the generic ones above. */
const INITIAL: Readonly<Record<string, string>> = {
  "flex-direction": "row",
  "flex-wrap": "nowrap",
  "grid-auto-flow": "row",
  "flex-grow": "0",
  "flex-shrink": "1",
  opacity: "1",
};

/** Container properties that only apply to flex or grid layouts. */
const FLEX_OR_GRID =
  /^(?:flex-direction|flex-wrap|justify-content|align-items|align-content|row-gap|column-gap)$/;

/**
 * Whether a computed value only restates the default, or applies to a layout the element does
 * not have (flex direction on a block); `styles` is every computed value of the element.
 */
export function isDefaultValue(
  property: string,
  value: string,
  styles: Readonly<Record<string, string>> = {},
): boolean {
  if (value === "" || DEFAULT_VALUE.test(value) || INITIAL[property] === value) return true;
  const side = /^border-(top|right|bottom|left)-color$/.exec(property)?.[1];
  if (side !== undefined) return styles[`border-${side}-width`] === "0px";
  const display = styles.display ?? "";
  if (property.startsWith("grid-")) return !display.includes("grid");
  if (FLEX_OR_GRID.test(property)) return !/flex|grid/.test(display);
  return false;
}

/** Computed values as CSS text, one commented block per group of shown properties (Copy CSS). */
export function computedCssText(
  styles: Readonly<Record<string, string>>,
  groups: readonly { title: string; properties: readonly string[] }[],
): string {
  return groups
    .map((group) => {
      const lines = group.properties
        .filter((property) => styles[property] !== undefined)
        .map((property) => `  ${property}: ${styles[property]};`);
      return lines.length === 0 ? "" : `/* ${group.title} */\n${lines.join("\n")}`;
    })
    .filter(Boolean)
    .join("\n");
}

/** Longest HTML snippet shown; Copy HTML always copies the whole element. */
export const MAX_SNIPPET_LENGTH = 4000;

/** The snippet as shown: cut at `MAX_SNIPPET_LENGTH` with an ellipsis line. */
export const displayedSnippet = (snippet: string): string =>
  snippet.length > MAX_SNIPPET_LENGTH ? `${snippet.slice(0, MAX_SNIPPET_LENGTH)}\n…` : snippet;

/** What the snippet needs of a parsed node: its source spans, attributes and children. */
type SourceNode = {
  attrs?: { name: string; value: string }[];
  sourceCodeLocation?: {
    attrs?: Record<string, { startOffset: number; endOffset: number } | undefined>;
  } | null;
  childNodes?: SourceNode[];
  content?: SourceNode;
};

type Edit = { from: number; to: number; text: string };

/** Edits removing `data-vid` and the managed classes from one element's start tag. */
function editsOf(node: SourceNode, html: string): Edit[] {
  const spans = node.sourceCodeLocation?.attrs;
  if (!spans || !node.attrs) return [];
  const edits: Edit[] = [];
  /** The attribute's span, with the whitespace before it. */
  const whole = (name: string) => {
    const span = spans[name];
    if (!span) return null;
    let from = span.startOffset;
    while (from > 0 && /\s/.test(html[from - 1] ?? "")) from--;
    return { from, to: span.endOffset };
  };
  const vid = whole(VID_ATTRIBUTE);
  if (vid) edits.push({ ...vid, text: "" });
  const classes = node.attrs.find((attr) => attr.name === "class")?.value;
  const span = spans.class;
  if (classes !== undefined && span) {
    const names = classes.split(/\s+/).filter(Boolean);
    const kept = names.filter((name) => !name.startsWith(MANAGED_CLASS_PREFIX));
    if (kept.length !== names.length) {
      const range = whole("class");
      if (range && kept.length === 0) edits.push({ ...range, text: "" });
      else
        edits.push({
          from: span.startOffset,
          to: span.endOffset,
          text: `class="${kept.join(" ")}"`,
        });
    }
  }
  return edits;
}

/**
 * The element's markup as written in the page source (not the rendered DOM), whole, without
 * what the editor adds: `data-vid` attributes and managed `virta-<vid>` classes, found through
 * the parsed attribute spans (quoted or not), so text and other attribute values are untouched.
 * Null when the source has no element with the vid.
 */
export function sourceSnippet(html: string, vid: string): string | null {
  let element;
  try {
    element = locate(html).elements.get(vid);
  } catch {
    return null;
  }
  if (!element) return null;
  const edits: Edit[] = [];
  const stack: SourceNode[] = [element.node as unknown as SourceNode];
  while (stack.length > 0) {
    const node = stack.pop()!;
    edits.push(...editsOf(node, html));
    if (node.childNodes) stack.push(...node.childNodes);
    if (node.content) stack.push(node.content);
  }
  let snippet = html.slice(element.start, element.end);
  for (const edit of edits
    .filter((e) => e.from >= element.start && e.to <= element.end)
    .sort((a, b) => b.from - a.from)) {
    snippet =
      snippet.slice(0, edit.from - element.start) +
      edit.text +
      snippet.slice(edit.to - element.start);
  }
  return snippet;
}

/** A custom element the selected element is, or sits in (07 · Components). */
export type ComponentOrigin = { tag: string; self: boolean };

/**
 * The closest custom element (tag with a hyphen) among the element and its ancestors in the
 * page source; null for a plain element.
 */
export function componentOrigin(html: string, vid: string): ComponentOrigin | null {
  let tree;
  try {
    tree = locate(html);
  } catch {
    return null;
  }
  let current = tree.elements.get(vid);
  while (current) {
    if (current.tagName.includes("-")) return { tag: current.tagName, self: current.vid === vid };
    current = current.parent === null ? undefined : tree.elements.get(current.parent);
  }
  return null;
}

/** An element the picker lists: vid, tag and first authored class. */
export type PickableElement = { vid: string; tag: string; className: string | null };

/** Most elements the picker lists. */
export const MAX_PICKABLE = 200;

/** The elements of the page source addressed by a vid, in document order. */
export function pickableElements(html: string): PickableElement[] {
  let tree;
  try {
    tree = locate(html);
  } catch {
    return [];
  }
  const list: PickableElement[] = [];
  for (const element of tree.elements.values()) {
    if (list.length >= MAX_PICKABLE) break;
    const classes = element.node.attrs.find((attr) => attr.name === "class")?.value ?? "";
    const className =
      classes.split(/\s+/).find((name) => name !== "" && !name.startsWith(MANAGED_CLASS_PREFIX)) ??
      null;
    list.push({ vid: element.vid, tag: element.tagName, className });
  }
  return list;
}
