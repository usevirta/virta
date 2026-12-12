import { isValidVid, VID_ATTRIBUTE } from "@virta/schema/vid";
import { defaultTreeAdapter, html as htmlSpec, parseFragment, serializeOuter } from "parse5";
import { LIMITS } from "./diagnostics";
import { formatPropValue, readPropValues } from "./props";
import { isSafeStyleAttribute, isSafeStyleValue, isSafeUrl, isSafeUrlList } from "./sanitize";
import {
  addLightStyle,
  declarativeShadowRoot,
  lightStyleLength,
  shadowRootLength,
} from "./shadow-html";
import { assignSlots, isBlankText } from "./slots";
import { escapedLength } from "./template";
import type { CompiledComponent, ComponentRegistry } from "./definition";
import type { Diagnostic, DiagnosticReporter } from "./diagnostics";
import type { PropValue } from "./props";
import type { SlotNodeAdapter } from "./slots";
import type { CompiledAttribute, CompiledNode, CompiledSlot } from "./template";
import type { DefaultTreeAdapterTypes } from "parse5";

/**
 * Marker on every element created by an expansion. Its value is the `data-vid` the element has
 * in the component template (empty when it has none), so the editor can tell component internals
 * from page nodes and map an internal element back to the master template (07, M5-08).
 */
export const PART_ATTRIBUTE = "data-virta-part";

/**
 * Vid of an expanded internal element: a deterministic function of the instance host vid and the
 * element's template vid. Stable across re-renders, reloads, browsers and workers, unique per
 * instance, so snapshots and flows can target component internals with a plain `Target.vid`.
 */
export function deriveVid(hostVid: string, templateVid: string): string {
  const input = `${hostVid}:${templateVid}`;
  // cyrb53: a 53-bit string hash using only 32-bit integer operations.
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const hash = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return (hash % 36 ** 8).toString(36).padStart(8, "0");
}

export interface RenderedAttribute {
  name: string;
  value: string;
  namespace?: string;
  prefix?: string;
}

/** Node construction for one output (live DOM or parse5 tree). */
export interface RenderBackend<N, E extends N> {
  createElement(tag: string, namespace: string, attrs: readonly RenderedAttribute[]): E;
  createText(value: string): N;
  /** Appends to the element, or to its content fragment when it is a `<template>`. */
  append(parent: E, child: N, isTemplate: boolean): void;
}

export interface RenderOptions {
  /** Add `data-virta-part` markers (default true). Detach and export pass false. */
  markers?: boolean;
  /** Maps a URL attribute value after sanitization, e.g. `asset://` references to asset URLs. */
  resolveUrl?: (url: string) => string;
}

export interface RenderInput<N> extends RenderOptions {
  component: CompiledComponent;
  values: ReadonlyMap<string, PropValue>;
  hostVid: string | null;
  /**
   * Assigned children per slot name (light DOM), or `null` to render native `<slot>` elements
   * that the browser fills (shadow DOM).
   */
  slots: ReadonlyMap<string, readonly N[]> | null;
  report: DiagnosticReporter;
}

function renderAttribute(
  attr: CompiledAttribute,
  input: RenderInput<unknown>,
): RenderedAttribute | null {
  const tag = input.component.tag;
  // Native boolean attributes are enabled by presence, even when their text is "false".
  const single = attr.parts.length === 1 ? attr.parts[0] : undefined;
  if (single && typeof single !== "string") {
    const prop = input.values.get(single.name);
    if ((attr.name === "disabled" || attr.name === "required") && typeof prop === "boolean")
      return prop ? { name: attr.name, value: "" } : null;
    if (
      (prop == null || prop === "") &&
      single.name === "field-id" &&
      (attr.name === "id" || attr.name === "for")
    )
      return input.hostVid ? { name: attr.name, value: "field-" + input.hostVid } : null;
    if ((prop == null || prop === "") && ["src", "aria-label", "name"].includes(attr.name))
      return null;
  }
  let value = "";
  let dynamic = false;
  for (const part of attr.parts) {
    if (typeof part === "string") {
      value += part;
      continue;
    }
    dynamic = true;
    let text = formatPropValue(input.values.get(part.name));
    if (attr.kind === "style" && !isSafeStyleValue(text)) {
      input.report({
        code: "unsafe_style_value",
        tag,
        message: `Value of "${part.name}" cannot be used in a style attribute`,
      });
      text = "";
    }
    value += text;
  }
  const qualified = attr.prefix ? `${attr.prefix}:${attr.name}` : attr.name;
  // Always the final value: placeholders can combine into a scheme or a CSS function.
  const unsafe =
    (attr.kind === "url" && !isSafeUrl(value)) ||
    (attr.kind === "url-list" && !isSafeUrlList(qualified, value));
  if (unsafe) {
    input.report({ code: "unsafe_url", tag, message: `Unsafe URL in "${qualified}"` });
    return null;
  }
  if (dynamic && attr.kind === "style" && !isSafeStyleAttribute(value)) {
    input.report({
      code: "unsafe_style_value",
      tag,
      message: "A style attribute built from props cannot load resources",
    });
    return null;
  }
  if (attr.kind === "url" && input.resolveUrl) value = input.resolveUrl(value);
  const rendered: RenderedAttribute = { name: attr.name, value };
  if (attr.namespace) rendered.namespace = attr.namespace;
  if (attr.prefix) rendered.prefix = attr.prefix;
  return rendered;
}

function renderAttributes(
  attrs: readonly CompiledAttribute[],
  templateVid: string | null,
  input: RenderInput<unknown>,
  leading: readonly RenderedAttribute[] = [],
): RenderedAttribute[] {
  const out: RenderedAttribute[] = [...leading];
  for (const attr of attrs) {
    const rendered = renderAttribute(attr, input);
    if (rendered) out.push(rendered);
  }
  if (input.hostVid !== null && templateVid !== null) {
    out.push({ name: VID_ATTRIBUTE, value: deriveVid(input.hostVid, templateVid) });
  }
  if (input.markers !== false) out.push({ name: PART_ATTRIBUTE, value: templateVid ?? "" });
  return out;
}

function renderText(parts: CompiledNode & { kind: "text" }, input: RenderInput<unknown>): string {
  let text = "";
  for (const part of parts.parts) {
    text += typeof part === "string" ? part : formatPropValue(input.values.get(part.name));
  }
  return text;
}

export interface RenderResult<N> {
  nodes: N[];
  /**
   * Slots whose assigned children were placed. Children assigned to a slot that did not render
   * (inside an unused fallback, or a repeated name) are not in the output.
   */
  usedSlots: ReadonlySet<string>;
}

const HTML_NAMESPACE: string = htmlSpec.NS.HTML;

/**
 * Renders a compiled template for one instance. Light DOM: each `<slot>` is replaced by the
 * children assigned to it (moved, never copied), or by its fallback content. Every node created
 * here is new; slotted nodes are the only ones reused.
 */
export function renderTemplate<N, E extends N>(
  input: RenderInput<N>,
  backend: RenderBackend<N, E>,
): RenderResult<N> {
  const usedSlots = new Set<string>();
  const slots = input.slots;
  // Shadow DOM: a real `<slot>` the browser fills, with its fallback content inside.
  const renderNativeSlot = (node: CompiledSlot): E => {
    const leading = node.name === "" ? [] : [{ name: "name", value: node.name }];
    const slot = backend.createElement(
      "slot",
      HTML_NAMESPACE,
      renderAttributes(node.attrs, node.templateVid, input, leading),
    );
    const fallback: N[] = [];
    renderNodes(node.fallback, fallback);
    for (const child of fallback) backend.append(slot, child, false);
    return slot;
  };
  const renderNodes = (nodes: readonly CompiledNode[], out: N[]): void => {
    for (const node of nodes) {
      if (node.kind === "text") {
        out.push(backend.createText(renderText(node, input)));
        continue;
      }
      if (node.kind === "slot" && slots === null) {
        out.push(renderNativeSlot(node));
        continue;
      }
      if (node.kind === "slot") {
        const assigned = slots?.get(node.name);
        if (assigned && !usedSlots.has(node.name)) {
          usedSlots.add(node.name);
          out.push(...assigned);
        } else {
          renderNodes(node.fallback, out);
        }
        continue;
      }
      const element = backend.createElement(
        node.tag,
        node.namespace,
        renderAttributes(node.attrs, node.templateVid, input),
      );
      const children: N[] = [];
      renderNodes(node.children, children);
      for (const child of children) backend.append(element, child, node.isTemplate);
      out.push(element);
    }
  };
  const out: N[] = [];
  renderNodes(input.component.template.nodes, out);
  return { nodes: out, usedSlots };
}

/** What one render of an instance emits: nodes created and characters of text and values. */
export interface ExpansionCost {
  nodes: number;
  bytes: number;
}

/**
 * Upper bound of what rendering `component` with `values` emits (fallbacks included). Computed
 * before rendering, so an instance over budget is never partially expanded.
 */
export function expansionCost(
  component: CompiledComponent,
  values: ReadonlyMap<string, PropValue>,
): ExpansionCost {
  const { template } = component;
  let nodes = template.nodeCount;
  let bytes = template.literalLength;
  for (const [name, count] of template.placeholderCounts) {
    bytes += count * escapedLength(formatPropValue(values.get(name)));
  }
  if (component.encapsulation === "shadow") {
    // The shadow root (`<template shadowrootmode>` in HTML) and its copy of the CSS.
    nodes += component.css.trim() === "" ? 1 : 3;
    bytes += shadowRootLength(component);
  }
  return { nodes, bytes };
}

/** Budget shared by a root instance and every instance nested through its templates. */
export interface ExpansionBudget {
  nodes: number;
  bytes: number;
}

export function newBudget(): ExpansionBudget {
  return { nodes: LIMITS.maxExpandedNodes, bytes: LIMITS.maxExpandedBytes };
}

export function canAfford(budget: ExpansionBudget, cost: ExpansionCost): boolean {
  return budget.nodes >= cost.nodes && budget.bytes >= cost.bytes;
}

export function charge(budget: ExpansionBudget, cost: ExpansionCost, sign: 1 | -1): void {
  budget.nodes -= sign * cost.nodes;
  budget.bytes -= sign * cost.bytes;
}

/**
 * Where an instance sits: `chain` lists the components whose templates produced it (empty for
 * page nodes). A tag already in its chain is a cycle.
 */
export interface ExpansionContext {
  chain: readonly string[];
  budget: ExpansionBudget;
  /** Output budget of a whole `expandHtml` call, shared by all its roots. */
  output?: ExpansionBudget;
}

/**
 * Checks the recursion guards for an instance and reserves its cost in the budgets. Returns
 * false (with a diagnostic) when the instance must stay unexpanded.
 */
export function admitExpansion(
  component: CompiledComponent,
  context: ExpansionContext,
  cost: ExpansionCost,
  report: DiagnosticReporter,
): boolean {
  const { tag } = component;
  if (context.chain.includes(tag)) {
    report({
      code: "cycle",
      tag,
      message: `Component cycle: ${[...context.chain, tag].join(" > ")}`,
    });
    return false;
  }
  if (context.chain.length >= LIMITS.maxDepth) {
    report({ code: "max_depth", tag, message: "Components nested too deeply" });
    return false;
  }
  if (!canAfford(context.budget, cost) || (context.output && !canAfford(context.output, cost))) {
    report({ code: "budget_exceeded", tag, message: "Expansion exceeds the budget" });
    return false;
  }
  charge(context.budget, cost, 1);
  if (context.output) charge(context.output, cost, 1);
  return true;
}

/** Context for nodes created by expanding `tag` in `context`. */
export function innerContext(context: ExpansionContext, tag: string): ExpansionContext {
  return { ...context, chain: [...context.chain, tag] };
}

// ---------------------------------------------------------------------------------------------
// HTML expansion (parse5): the same rendering on a parsed tree, identical in browsers and Node.

type P5Node = DefaultTreeAdapterTypes.ChildNode;
type P5Element = DefaultTreeAdapterTypes.Element;

function isP5Element(node: P5Node): node is P5Element {
  return "tagName" in node;
}

function p5Attribute(element: P5Element, name: string): string | null {
  const attr = element.attrs.find((a) => !a.prefix && a.name === name);
  return attr ? attr.value : null;
}

const p5SlotAdapter: SlotNodeAdapter<P5Node> = {
  slotAttribute: (node) => (isP5Element(node) ? p5Attribute(node, "slot") : null),
  hasContent: (node) =>
    isP5Element(node) || (node.nodeName === "#text" && "value" in node && !isBlankText(node.value)),
};

const p5Backend: RenderBackend<P5Node, P5Element> = {
  createElement(tag, namespace, attrs) {
    const element = defaultTreeAdapter.createElement(
      tag,
      namespace as htmlSpec.NS,
      attrs.map((attr) => ({ ...attr })),
    );
    if (namespace === String(htmlSpec.NS.HTML) && tag === "template") {
      const template = element as DefaultTreeAdapterTypes.Template;
      defaultTreeAdapter.setTemplateContent(template, defaultTreeAdapter.createDocumentFragment());
    }
    return element;
  },
  createText: (value) => defaultTreeAdapter.createTextNode(value),
  append(parent, child, isTemplate) {
    const target = isTemplate
      ? defaultTreeAdapter.getTemplateContent(parent as DefaultTreeAdapterTypes.Template)
      : parent;
    defaultTreeAdapter.appendChild(target, child);
  },
};

/** A declarative shadow root being filled, and the light components whose CSS it holds. */
interface ShadowTree {
  content: DefaultTreeAdapterTypes.DocumentFragment;
  lightTags: Set<string>;
}

export interface ExpandHtmlOptions extends RenderOptions {
  /**
   * Expand only the instances of the input itself, one level: the rendered internals and the
   * slotted children are left as written, nested instances included (detach).
   */
  shallow?: boolean;
}

export interface ExpandHtmlResult {
  html: string;
  diagnostics: Diagnostic[];
  /** Component tags expanded at least once, in first-use order. */
  usedTags: string[];
}

/**
 * Expands every component instance in page HTML (body content) into its light DOM, nested
 * instances included: the same result `defineComponents` produces in a live document, as an
 * HTML string. Shadow DOM components get a declarative shadow root (`<template
 * shadowrootmode="open">`) holding their CSS and template with native slots. Used for detach,
 * static rendering and export. The input must be unexpanded source.
 */
export function expandHtml(
  html: string,
  components: ComponentRegistry,
  { shallow = false, ...options }: ExpandHtmlOptions = {},
): ExpandHtmlResult {
  const diagnostics: Diagnostic[] = [];
  const report: DiagnosticReporter = (diagnostic) => diagnostics.push(diagnostic);
  const usedTags: string[] = [];
  const context = defaultTreeAdapter.createElement("body", htmlSpec.NS.HTML, []);
  const fragment = parseFragment(context, html, { scriptingEnabled: true });
  // Slotted nodes keep the context they were authored in (page or template), even when a slot
  // forwards them through further instances.
  const overrides = new Map<P5Node, ExpansionContext | null>();
  const output: ExpansionBudget = { nodes: Infinity, bytes: LIMITS.maxOutputLength };
  const pageContext = (): ExpansionContext => ({ chain: [], budget: newBudget(), output });
  // Iterative pre-order walk: deeply nested markup must not overflow the call stack. `shadow`
  // is the declarative shadow root a node lives in, where light component CSS must be copied.
  const stack: { node: P5Node; context: ExpansionContext | null; shadow: ShadowTree | null }[] = [];
  const pushChildren = (
    parent: P5Element | DefaultTreeAdapterTypes.DocumentFragment,
    inherited: ExpansionContext | null,
    shadow: ShadowTree | null,
  ) => {
    const children = parent.childNodes;
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i]!;
      stack.push({
        node: child,
        context: overrides.has(child) ? overrides.get(child)! : inherited,
        shadow,
      });
    }
  };
  pushChildren(fragment, null, null);
  while (stack.length > 0) {
    const { node, context: inherited, shadow } = stack.pop()!;
    // `<template>` content is inert: custom elements there are never connected.
    if (!isP5Element(node) || node.tagName === "template") continue;
    const component =
      node.namespaceURI === htmlSpec.NS.HTML ? components.get(node.tagName) : undefined;
    if (!component) {
      pushChildren(node, inherited, shadow);
      continue;
    }
    // Page nodes (no template chain) start a new root with its own budget.
    const hostContext = inherited ?? pageContext();
    const values = readPropValues(
      component,
      (name) => p5Attribute(node, name),
      report,
      component.tag,
    );
    const cost = expansionCost(component, values);
    // A light component inside a declarative root brings its CSS there, once per root.
    const styleShadowRoot =
      component.encapsulation === "light" &&
      component.css.trim() !== "" &&
      shadow !== null &&
      !shadow.lightTags.has(component.tag);
    if (styleShadowRoot) {
      cost.nodes += 2;
      cost.bytes += lightStyleLength(component);
    }
    if (!admitExpansion(component, hostContext, cost, report)) {
      pushChildren(node, inherited, shadow);
      continue;
    }
    if (styleShadowRoot) {
      shadow.lightTags.add(component.tag);
      addLightStyle(shadow.content, component);
    }
    if (!usedTags.includes(component.tag)) usedTags.push(component.tag);
    const vid = p5Attribute(node, VID_ATTRIBUTE);
    const input = {
      ...options,
      component,
      values,
      hostVid: vid !== null && isValidVid(vid) ? vid : null,
      report,
    };
    if (component.encapsulation === "shadow") {
      // Declarative shadow DOM: the light children stay where they are, native slots show them.
      const root = declarativeShadowRoot(
        component.css,
        renderTemplate({ ...input, slots: null }, p5Backend).nodes,
      );
      if (!shallow) pushChildren(node, inherited, shadow);
      const content = defaultTreeAdapter.getTemplateContent(root);
      if (!shallow) {
        pushChildren(content, innerContext(hostContext, component.tag), {
          content,
          lightTags: new Set(),
        });
      }
      const first = node.childNodes[0];
      if (first) defaultTreeAdapter.insertBefore(node, root, first);
      else defaultTreeAdapter.appendChild(node, root);
      continue;
    }
    const { assigned } = assignSlots(node.childNodes, component.template.slotNames, p5SlotAdapter);
    for (const nodes of assigned.values()) {
      for (const slotted of nodes) {
        if (!overrides.has(slotted)) overrides.set(slotted, inherited);
      }
    }
    for (const child of node.childNodes) (child as { parentNode: unknown }).parentNode = null;
    node.childNodes = [];
    const rendered = renderTemplate({ ...input, slots: assigned }, p5Backend);
    for (const child of rendered.nodes) defaultTreeAdapter.appendChild(node, child);
    if (!shallow) pushChildren(node, innerContext(hostContext, component.tag), shadow);
  }
  return { html: serializeFragment(fragment), diagnostics, usedTags };
}

/**
 * Serializes like parse5 `serialize`, but iteratively: expanded trees nest far deeper than
 * authored markup and the recursive serializer would overflow the call stack. Each node is
 * serialized by parse5 itself (start tags through a childless copy), so the output is the same.
 */
function serializeFragment(fragment: DefaultTreeAdapterTypes.DocumentFragment): string {
  const out: string[] = [];
  const stack: { children: readonly P5Node[]; index: number; close: string }[] = [
    { children: fragment.childNodes, index: 0, close: "" },
  ];
  while (stack.length > 0) {
    const frame = stack[stack.length - 1]!;
    const node = frame.children[frame.index++];
    if (node === undefined) {
      out.push(frame.close);
      stack.pop();
      continue;
    }
    if (!isP5Element(node)) {
      out.push(serializeOuter(node));
      continue;
    }
    const isTemplate = node.tagName === "template" && node.namespaceURI === htmlSpec.NS.HTML;
    const shell = defaultTreeAdapter.createElement(node.tagName, node.namespaceURI, node.attrs);
    if (isTemplate) {
      defaultTreeAdapter.setTemplateContent(
        shell as DefaultTreeAdapterTypes.Template,
        defaultTreeAdapter.createDocumentFragment(),
      );
    }
    const close = `</${node.tagName}>`;
    const empty = serializeOuter(shell);
    if (!empty.endsWith(close)) {
      // Void element: no content and no end tag.
      out.push(empty);
      continue;
    }
    out.push(empty.slice(0, -close.length));
    const container = isTemplate
      ? defaultTreeAdapter.getTemplateContent(node as DefaultTreeAdapterTypes.Template)
      : node;
    stack.push({ children: container.childNodes, index: 0, close });
  }
  return out.join("");
}
