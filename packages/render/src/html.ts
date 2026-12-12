import { applyEdits, VID_ATTRIBUTE } from "@virta/schema/vid";
import { defaultTreeAdapter, html as htmlSpec, parseFragment } from "parse5";
import { rewriteCssAssets, rewriteSrcset, rewriteUrlValue } from "./assets";
import { escapeHtmlAttribute } from "./escape";
import type { AssetResolver } from "./assets";
import type { TextEdit } from "@virta/schema/vid";
import type { DefaultTreeAdapterTypes } from "parse5";

type Element = DefaultTreeAdapterTypes.Element;
type ParentNode = DefaultTreeAdapterTypes.ParentNode;
type ChildNode = DefaultTreeAdapterTypes.ChildNode;

/** Attributes holding a single URL. `xlink:href` is the legacy SVG form. */
const URL_ATTRIBUTES: ReadonlySet<string> = new Set([
  "src",
  "href",
  "xlink:href",
  "poster",
  "data",
]);

/** An attribute as written in the source, located by re-tokenizing the start tag. */
export interface SourceAttribute {
  /** ASCII-lowercased name as written. */
  name: string;
  nameStart: number;
  nameEnd: number;
  /** Span replaced when the value changes: value plus its quotes; empty at `nameEnd` if absent. */
  valueSpanStart: number;
  valueSpanEnd: number;
}

function isTagWhitespace(c: number): boolean {
  return c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d || c === 0x20;
}

function tagNameEnd(source: string, start: number): number {
  let i = start + 1;
  while (i < source.length) {
    const c = source.charCodeAt(i);
    if (isTagWhitespace(c) || c === 0x2f || c === 0x3e) break;
    i++;
  }
  return i;
}

/**
 * Re-tokenizes the attributes of a start tag following the HTML tokenizer states (the same
 * approach as the vid normalizer). Returns `null` when the tag is not terminated.
 */
export function scanAttributes(
  source: string,
  from: number,
): { end: number; attributes: SourceAttribute[] } | null {
  const attributes: SourceAttribute[] = [];
  const length = source.length;
  let i = from;
  while (i < length) {
    let c = source.charCodeAt(i);
    if (isTagWhitespace(c) || c === 0x2f) {
      i++;
      continue;
    }
    if (c === 0x3e) return { end: i + 1, attributes };
    // Attribute name; a leading `=` is part of the name.
    const nameStart = i;
    i++;
    while (i < length) {
      c = source.charCodeAt(i);
      if (isTagWhitespace(c) || c === 0x2f || c === 0x3e || c === 0x3d) break;
      i++;
    }
    const nameEnd = i;
    const name = source.slice(nameStart, nameEnd).replace(/[A-Z]/g, (ch) => ch.toLowerCase());
    while (i < length && isTagWhitespace(source.charCodeAt(i))) i++;
    if (i >= length || source.charCodeAt(i) !== 0x3d) {
      attributes.push({ name, nameStart, nameEnd, valueSpanStart: nameEnd, valueSpanEnd: nameEnd });
      continue;
    }
    i++;
    while (i < length && isTagWhitespace(source.charCodeAt(i))) i++;
    if (i >= length) return null;
    c = source.charCodeAt(i);
    const valueSpanStart = i;
    if (c === 0x22 || c === 0x27) {
      const close = source.indexOf(source[i]!, i + 1);
      if (close === -1) return null;
      i = close + 1;
    } else {
      while (i < length) {
        c = source.charCodeAt(i);
        if (isTagWhitespace(c) || c === 0x3e) break;
        i++;
      }
    }
    attributes.push({ name, nameStart, nameEnd, valueSpanStart, valueSpanEnd: i });
  }
  return null;
}

function parsedName(attr: DefaultTreeAdapterTypes.Element["attrs"][number]): string {
  return (attr.prefix ? `${attr.prefix}:${attr.name}` : attr.name).toLowerCase();
}

/**
 * Pairs each parsed attribute with its source span. `null` when the re-tokenization disagrees
 * with the parser, in which case the element is left untouched.
 */
export function locateAttributes(
  source: string,
  element: Element,
  start: number,
  end: number,
): Map<string, { value: string; spans: SourceAttribute[] }> | null {
  const scanned = scanAttributes(source, tagNameEnd(source, start));
  if (!scanned || scanned.end !== end) return null;
  const byName = new Map<string, SourceAttribute[]>();
  for (const attribute of scanned.attributes) {
    const list = byName.get(attribute.name);
    if (list) list.push(attribute);
    else byName.set(attribute.name, [attribute]);
  }
  if (byName.size !== element.attrs.length) return null;
  const located = new Map<string, { value: string; spans: SourceAttribute[] }>();
  for (const attr of element.attrs) {
    const spans = byName.get(parsedName(attr));
    if (!spans) return null;
    located.set(parsedName(attr), { value: attr.value, spans });
  }
  return located;
}

/** Removes an attribute and one separating space before it when that keeps tokens apart. */
export function removalEdit(source: string, attribute: SourceAttribute): TextEdit {
  let start = attribute.nameStart;
  const next = source.charCodeAt(attribute.valueSpanEnd);
  if (
    isTagWhitespace(source.charCodeAt(start - 1)) &&
    (isTagWhitespace(next) || next === 0x2f || next === 0x3e)
  ) {
    start--;
  }
  return { index: start, deleteCount: attribute.valueSpanEnd - start, insert: "" };
}

export function valueEdit(attribute: SourceAttribute, value: string): TextEdit {
  const hasValue = attribute.valueSpanEnd > attribute.nameEnd;
  return {
    index: hasValue ? attribute.valueSpanStart : attribute.nameEnd,
    deleteCount: hasValue ? attribute.valueSpanEnd - attribute.valueSpanStart : 0,
    insert: `${hasValue ? "" : "="}"${escapeHtmlAttribute(value)}"`,
  };
}

function rewriteAttributeValue(name: string, value: string, resolve: AssetResolver): string {
  if (name === "srcset") return rewriteSrcset(value, resolve);
  if (name === "style") return rewriteCssAssets(value, resolve);
  if (URL_ATTRIBUTES.has(name)) return rewriteUrlValue(value, resolve);
  return value;
}

export interface RewriteHtmlOptions {
  /** Exported custom elements can receive an asset URL through any prop attribute. */
  customElementAssets?: boolean;
  /** Remove every `data-vid` attribute (export). */
  stripVids: boolean;
  /** Rewrite `asset://` references in URL attributes, `style` attributes and `<style>` text. */
  resolveAsset?: AssetResolver;
}

function isElement(node: ChildNode): node is Element {
  return "tagName" in node;
}

/**
 * Rewrites the page HTML (body content) with minimal text edits located by parsing (HTML5 tree
 * construction, including `<template>` contents) and re-tokenizing each start tag. Only attribute
 * value spans and `<style>` text are touched; any element whose start tag cannot be located
 * exactly is left as written.
 */
export function rewriteHtml(source: string, options: RewriteHtmlOptions): string {
  const { stripVids, resolveAsset } = options;
  if (!stripVids && !resolveAsset) return source;
  const context = defaultTreeAdapter.createElement("body", htmlSpec.NS.HTML, []);
  const fragment = parseFragment(context, source, {
    sourceCodeLocationInfo: true,
    scriptingEnabled: true,
  });
  const edits: TextEdit[] = [];
  const seenStarts = new Set<number>();
  // Iterative walk: deeply nested markup must not overflow the call stack.
  const stack: ParentNode[] = [fragment];
  while (stack.length > 0) {
    const node = stack.pop()!;
    const children = node.childNodes;
    for (let k = children.length - 1; k >= 0; k--) {
      const child = children[k]!;
      if (!isElement(child)) continue;
      stack.push(child);
      // HTML `<template>` keeps its parsed children in a separate content fragment.
      if ("content" in child) stack.push(child.content);
      const startTag = child.sourceCodeLocation?.startTag;
      // Formatting elements cloned by the adoption agency algorithm share one start tag.
      if (!startTag || seenStarts.has(startTag.startOffset)) continue;
      seenStarts.add(startTag.startOffset);
      const located = locateAttributes(source, child, startTag.startOffset, startTag.endOffset);
      if (located) {
        for (const [name, { value, spans }] of located) {
          if (stripVids && name === VID_ATTRIBUTE) {
            for (const span of spans) edits.push(removalEdit(source, span));
            continue;
          }
          if (!resolveAsset) continue;
          const rewritten =
            options.customElementAssets &&
            child.tagName.includes("-") &&
            /^\s*asset:\/\//i.test(value) &&
            name !== "srcset"
              ? rewriteUrlValue(value, resolveAsset)
              : rewriteAttributeValue(name, value, resolveAsset);
          if (rewritten !== value) edits.push(valueEdit(spans[0]!, rewritten));
        }
      }
      if (resolveAsset && child.tagName === "style" && child.namespaceURI === htmlSpec.NS.HTML) {
        const text = child.childNodes[0];
        const location = text?.sourceCodeLocation;
        if (text && location) {
          const css = source.slice(location.startOffset, location.endOffset);
          const rewritten = rewriteCssAssets(css, resolveAsset);
          if (rewritten !== css) {
            edits.push({
              index: location.startOffset,
              deleteCount: location.endOffset - location.startOffset,
              insert: rewritten,
            });
          }
        }
      }
    }
  }
  edits.sort((a, b) => a.index - b.index);
  return applyEdits(source, edits);
}
