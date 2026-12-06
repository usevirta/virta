import { isValidVid, VID_ATTRIBUTE } from "@virta/schema/vid";
import { html as htmlSpec, parseFragment } from "parse5";
import { LIMITS } from "./diagnostics";
import { parsePlaceholders } from "./props";
import { attributeKind, isAllowedAttributeName, isSafeUrl, isSafeUrlList } from "./sanitize";
import type { DiagnosticReporter } from "./diagnostics";
import type { TextPart } from "./props";
import type { AttributeKind } from "./sanitize";
import type { DefaultTreeAdapterTypes } from "parse5";

type ParsedNode = DefaultTreeAdapterTypes.ChildNode;
type ParsedElement = DefaultTreeAdapterTypes.Element;

/**
 * A component template parsed once (HTML5 tree construction, `<template>` context so any
 * content model is accepted) into plain data that every backend renders the same way.
 */
export interface CompiledAttribute {
  /** Local name, as the parser produced it. */
  name: string;
  namespace?: string;
  prefix?: string;
  parts: TextPart[];
  kind: AttributeKind;
}

export interface CompiledElement {
  kind: "element";
  tag: string;
  namespace: string;
  attrs: CompiledAttribute[];
  /** The `data-vid` the element carries in the template, if valid. */
  templateVid: string | null;
  /** For `<template>` elements: the children form the inert content fragment. */
  isTemplate: boolean;
  children: CompiledNode[];
}

export interface CompiledText {
  kind: "text";
  parts: TextPart[];
}

/** A `<slot>` of the template; `fallback` renders when nothing is assigned to it. */
export interface CompiledSlot {
  kind: "slot";
  name: string;
  /** Attributes other than `name`, kept on native slots (shadow encapsulation). */
  attrs: CompiledAttribute[];
  templateVid: string | null;
  fallback: CompiledNode[];
}

export type CompiledNode = CompiledElement | CompiledText | CompiledSlot;

export interface CompiledTemplate {
  nodes: CompiledNode[];
  /** Upper bound of the nodes one render creates (fallbacks included, slotted nodes excluded). */
  nodeCount: number;
  /**
   * Upper bound of the serialized characters one render emits besides substituted values:
   * markup (tags, attribute names, quotes, vid and marker attributes) and escaped literal text
   * and attribute values, fallbacks included.
   */
  literalLength: number;
  /** How many times each prop or variant is substituted (fallbacks included). */
  placeholderCounts: ReadonlyMap<string, number>;
  /** Slot names in template order, first occurrence only. */
  slotNames: string[];
}

/** Text content of these elements is raw: placeholders there stay literal. */
const RAW_TEXT_ELEMENTS: ReadonlySet<string> = new Set([
  "iframe",
  "noembed",
  "noframes",
  "noscript",
  "plaintext",
  "style",
  "xmp",
]);

/** Prefix reserved for attributes written by Virta itself. */
const RESERVED_ATTRIBUTE_PREFIX = "data-virta-";

class TooLarge extends Error {}

interface CompileState {
  known: ReadonlySet<string>;
  report: DiagnosticReporter;
  tag: string;
  count: number;
  slotNames: string[];
  slotDefaults: ReadonlyMap<string, string>;
  literalLength: number;
  placeholderCounts: Map<string, number>;
}

/**
 * Serialized length bound of text: escaping turns `& < > "` and no-break spaces into entities
 * of at most 6 characters.
 */
export function escapedLength(text: string): number {
  let length = text.length;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 0x26 || code === 0x3c || code === 0x3e || code === 0x22 || code === 0xa0) {
      length += 5;
    }
  }
  return length;
}

/**
 * Markup of one element besides its attributes: `<tag>`, `</tag>` and room for the `data-vid`
 * and `data-virta-part` attributes an expansion adds.
 */
function elementMarkupLength(tag: string): number {
  return 2 * tag.length + 5 + 64;
}

/** Records the output size of parts for the expansion budget. */
function measureParts(state: CompileState, parts: readonly TextPart[]): void {
  for (const part of parts) {
    if (typeof part === "string") {
      state.literalLength += escapedLength(part);
    } else {
      state.placeholderCounts.set(part.name, (state.placeholderCounts.get(part.name) ?? 0) + 1);
    }
  }
}

function literalValue(parts: readonly TextPart[]): string | null {
  let value = "";
  for (const part of parts) {
    if (typeof part !== "string") return null;
    value += part;
  }
  return value;
}

/** SVG animation elements that write the attribute named by `attributeName`. */
const SVG_ATTRIBUTE_ANIMATIONS: ReadonlySet<string> = new Set(["animate", "animateColor", "set"]);

/**
 * Elements removed from templates: `<base>` changes how every URL of the page resolves,
 * `<meta http-equiv>` can refresh to any URL, and SVG animations can write a URL or style
 * attribute (or an attribute chosen by a placeholder) past the URL policy.
 */
function removedElementReason(element: ParsedElement): string | null {
  const namespace: string = element.namespaceURI;
  if (namespace === String(htmlSpec.NS.HTML)) {
    if (element.tagName === "base") return "<base> is not allowed in templates";
    if (element.tagName === "meta" && element.attrs.some((attr) => attr.name === "http-equiv")) {
      return "<meta http-equiv> is not allowed in templates";
    }
    return null;
  }
  if (namespace === String(htmlSpec.NS.SVG) && SVG_ATTRIBUTE_ANIMATIONS.has(element.tagName)) {
    const target = element.attrs.find((attr) => !attr.prefix && attr.name === "attributeName");
    const name = target?.value.trim() ?? "";
    if (
      name === "" ||
      name.includes("{{") ||
      attributeKind(name) !== "plain" ||
      /^on/i.test(name)
    ) {
      return `<${element.tagName}> of "${name}" is not allowed in templates`;
    }
  }
  return null;
}

function isElement(node: ParsedNode): node is ParsedElement {
  return "tagName" in node;
}

function qualifiedName(attr: { name: string; prefix?: string }): string {
  return attr.prefix ? `${attr.prefix}:${attr.name}` : attr.name;
}

function countNode(state: CompileState): void {
  state.count++;
  if (state.count > LIMITS.maxTemplateNodes) throw new TooLarge();
}

function compileAttributes(
  element: ParsedElement,
  state: CompileState,
  skip: ReadonlySet<string>,
): { attrs: CompiledAttribute[]; templateVid: string | null } {
  const attrs: CompiledAttribute[] = [];
  let templateVid: string | null = null;
  for (const attr of element.attrs) {
    const name = qualifiedName(attr);
    const lower = name.toLowerCase();
    if (skip.has(lower)) continue;
    if (lower === VID_ATTRIBUTE) {
      if (isValidVid(attr.value)) templateVid = attr.value;
      continue;
    }
    if (lower.startsWith(RESERVED_ATTRIBUTE_PREFIX) || !isAllowedAttributeName(name)) {
      state.report({
        code: "removed_attribute",
        tag: state.tag,
        message: `Attribute "${name}" is not allowed in templates`,
      });
      continue;
    }
    const kind = attributeKind(name);
    const parts = parsePlaceholders(attr.value, state.known, state.report, state.tag);
    // Unknown placeholders are gone: check the value that will actually be emitted. Values
    // with placeholders are checked again after substitution.
    const literal = literalValue(parts);
    if (literal !== null) {
      const unsafe =
        (kind === "url" && !isSafeUrl(literal)) ||
        (kind === "url-list" && !isSafeUrlList(name, literal));
      if (unsafe) {
        state.report({ code: "unsafe_url", tag: state.tag, message: `Unsafe URL in "${name}"` });
        continue;
      }
    }
    // ` name=""` around the value.
    state.literalLength += name.length + 4;
    measureParts(state, parts);
    const compiled: CompiledAttribute = { name: attr.name, parts, kind };
    if (attr.namespace) compiled.namespace = attr.namespace;
    if (attr.prefix) compiled.prefix = attr.prefix;
    attrs.push(compiled);
  }
  return { attrs, templateVid };
}

function compileChildren(
  nodes: readonly ParsedNode[],
  state: CompileState,
  depth: number,
  rawText: boolean,
): CompiledNode[] {
  if (depth > LIMITS.maxTemplateDepth) throw new TooLarge();
  const out: CompiledNode[] = [];
  for (const node of nodes) {
    if (node.nodeName === "#text" && "value" in node) {
      countNode(state);
      const parts = rawText
        ? [node.value]
        : parsePlaceholders(node.value, state.known, state.report, state.tag);
      measureParts(state, parts);
      out.push({ kind: "text", parts });
      continue;
    }
    // Comments and other non-element nodes are not part of the rendered component.
    if (!isElement(node)) continue;
    if (node.tagName === "script") {
      state.report({
        code: "removed_script",
        tag: state.tag,
        message: "Scripts are not allowed in templates",
      });
      continue;
    }
    const removed = removedElementReason(node);
    if (removed !== null) {
      state.report({ code: "removed_element", tag: state.tag, message: removed });
      continue;
    }
    countNode(state);
    state.literalLength += elementMarkupLength(node.tagName);
    const isHtml = node.namespaceURI === htmlSpec.NS.HTML;
    if (isHtml && node.tagName === "slot") {
      const nameAttr = node.attrs.find((attr) => !attr.prefix && attr.name === "name");
      const name = nameAttr?.value ?? "";
      // Native slots (shadow DOM) keep their name.
      state.literalLength += escapedLength(name) + 8;
      const { attrs, templateVid } = compileAttributes(node, state, new Set(["name"]));
      let fallback = compileChildren(node.childNodes, state, depth + 1, false);
      const declaredDefault = state.slotDefaults.get(name);
      if (fallback.length === 0 && declaredDefault !== undefined) {
        // Declared defaults are plain content: a slot inside one never expands defaults again.
        const defaults = state.slotDefaults;
        state.slotDefaults = new Map();
        fallback = compileChildren(parseTemplateSource(declaredDefault), state, depth + 1, false);
        state.slotDefaults = defaults;
      }
      if (!state.slotNames.includes(name)) state.slotNames.push(name);
      out.push({ kind: "slot", name, attrs, templateVid, fallback });
      continue;
    }
    const { attrs, templateVid } = compileAttributes(node, state, new Set());
    const isTemplate = isHtml && node.tagName === "template";
    const childNodes =
      isTemplate && "content" in node
        ? (node.content as { childNodes: ParsedNode[] }).childNodes
        : node.childNodes;
    const children = compileChildren(
      childNodes,
      state,
      depth + 1,
      // SVG `<style>` is CSS too: no placeholders there either.
      (isHtml && RAW_TEXT_ELEMENTS.has(node.tagName)) || node.tagName === "style",
    );
    out.push({
      kind: "element",
      tag: node.tagName,
      namespace: node.namespaceURI,
      attrs,
      templateVid,
      isTemplate,
      children,
    });
  }
  return out;
}

function parseTemplateSource(source: string): ParsedNode[] {
  // Default context is `<template>`: rows, cells and options parse as written.
  return parseFragment(source, { scriptingEnabled: true }).childNodes;
}

export interface CompileTemplateInput {
  tag: string;
  template: string;
  /** Prop and variant names usable in placeholders. */
  names: ReadonlySet<string>;
  /** Declared slot default content (HTML), used when the template slot is empty. */
  slotDefaults: ReadonlyMap<string, string>;
}

/** Compiles a template; `null` (with a diagnostic) when it exceeds the limits. */
export function compileTemplate(
  input: CompileTemplateInput,
  report: DiagnosticReporter,
): CompiledTemplate | null {
  const state: CompileState = {
    known: input.names,
    report,
    tag: input.tag,
    count: 0,
    slotNames: [],
    slotDefaults: input.slotDefaults,
    literalLength: 0,
    placeholderCounts: new Map(),
  };
  try {
    const nodes = compileChildren(parseTemplateSource(input.template), state, 0, false);
    return {
      nodes,
      nodeCount: state.count,
      literalLength: state.literalLength,
      placeholderCounts: state.placeholderCounts,
      slotNames: state.slotNames,
    };
  } catch (error) {
    if (!(error instanceof TooLarge)) throw error;
    report({ code: "template_too_large", tag: input.tag, message: "Template exceeds the limits" });
    return null;
  }
}
