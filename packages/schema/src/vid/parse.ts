import { defaultTreeAdapter, html as htmlSpec, parseFragment } from "parse5";
import type { DefaultTreeAdapterTypes } from "parse5";

export const VID_ATTRIBUTE = "data-vid";

/**
 * Elements that never render a box, run as code, or hold inert content. They neither receive
 * nor are checked for a vid. `<template>` contents live in a separate fragment and are skipped too.
 */
const EXCLUDED_HTML_TAGS: ReadonlySet<string> = new Set([
  "base",
  "link",
  "meta",
  "noscript",
  "script",
  "style",
  "template",
  "title",
]);

/**
 * Where the `data-vid` attribute and its value sit in the source text, as found by re-tokenizing
 * the start tag (parse5 attribute locations are unreliable for malformed values).
 */
export interface VidAttributeSpan {
  /** Decoded attribute value as the browser sees it. */
  value: string;
  /** End offset of the attribute name: where `="..."` goes when there is no `=` part. */
  nameEnd: number;
  /**
   * Raw value span, quotes excluded. `null` when the attribute has no `=` part. Empty (at the
   * tag's `>`) when `=` is followed by no value.
   */
  valueStart: number | null;
  valueEnd: number | null;
}

/** An element of the page that carries (or must carry) a vid, with its start tag position. */
export interface VidElement {
  tagName: string;
  /** Offset of `<` of the start tag. */
  start: number;
  /** Offset just after the start tag's `>`. */
  end: number;
  /**
   * Offset where the element ends in the source: after its end tag, where the parser closed it
   * implicitly, or the start tag's end for void elements.
   */
  elementEnd: number;
  /** Offset just after the tag name: where a new attribute is inserted. */
  nameEnd: number;
  attribute: VidAttributeSpan | null;
  /**
   * Whether the start tag can be edited safely. `false` when re-tokenizing the tag disagrees with
   * the parser; such an element is never edited (see `normalizeVids`).
   */
  editable: boolean;
  /** Index of the nearest eligible ancestor in the element list, or -1. */
  parent: number;
  depth: number;
  /** Indices of the eligible siblings before and after this element, or -1. */
  previousSibling: number;
  nextSibling: number;
  siblingIndex: number;
  /** The `id` attribute, or null when absent or empty. */
  idAttribute: string | null;
  /** The class names of the `class` attribute, in source order. */
  classNames: string[];
  /** The element's own text (direct text children), whitespace collapsed and trimmed. */
  ownText: string;
}

type Element = DefaultTreeAdapterTypes.Element;
type ParentNode = DefaultTreeAdapterTypes.ParentNode;

function isElement(node: DefaultTreeAdapterTypes.ChildNode): node is Element {
  return "tagName" in node;
}

/** Longest own text kept per element: enough to tell elements apart, bounded for large pages. */
const MAX_OWN_TEXT = 200;
const WHITESPACE_RUN = /\s+/g;

function attributeValue(element: Element, name: string): string | undefined {
  return element.attrs.find((a) => a.name === name && !a.prefix)?.value;
}

function ownTextOf(element: Element): string {
  let text = "";
  for (const child of element.childNodes) {
    if (child.nodeName === "#text") text += (child as DefaultTreeAdapterTypes.TextNode).value;
    if (text.length > MAX_OWN_TEXT * 4) break;
  }
  return text.replace(WHITESPACE_RUN, " ").trim().slice(0, MAX_OWN_TEXT);
}

function isExcluded(element: Element): boolean {
  return element.namespaceURI === htmlSpec.NS.HTML && EXCLUDED_HTML_TAGS.has(element.tagName);
}

function tagNameEnd(source: string, start: number): number {
  let i = start + 1;
  while (i < source.length) {
    const c = source.charCodeAt(i);
    // Tag names end at whitespace, `/` or `>` (HTML tokenizer, tag name state).
    if (
      c === 0x20 ||
      c === 0x09 ||
      c === 0x0a ||
      c === 0x0c ||
      c === 0x0d ||
      c === 0x2f ||
      c === 0x3e
    )
      break;
    i++;
  }
  return i;
}

function isTagWhitespace(c: number): boolean {
  // Tab, LF, FF, space; CR too since the tokenizer only ever sees it normalized to LF.
  return c === 0x09 || c === 0x0a || c === 0x0c || c === 0x0d || c === 0x20;
}

const LOWER_ASCII = /[A-Z]/g;

interface ScannedTag {
  /** Offset just after the closing `>`, or -1 when the tag is not terminated. */
  end: number;
  /** First `data-vid` attribute (the parser drops later duplicates). */
  attribute: Omit<VidAttributeSpan, "value"> | null;
}

/**
 * Re-tokenizes the attributes of a start tag from `nameEnd` following the HTML tokenizer states
 * (before/after attribute name, quoted and unquoted values, self-closing start tag).
 * Iterates over the source text only; never throws.
 */
function scanStartTag(source: string, nameEnd: number): ScannedTag {
  let attribute: ScannedTag["attribute"] = null;
  let i = nameEnd;
  const length = source.length;
  while (i < length) {
    let c = source.charCodeAt(i);
    if (isTagWhitespace(c)) {
      i++;
      continue;
    }
    if (c === 0x3e) return { end: i + 1, attribute };
    if (c === 0x2f) {
      i++;
      continue;
    }
    // Attribute name; a leading `=` is part of the name.
    const nameStart = i;
    i++;
    while (i < length) {
      c = source.charCodeAt(i);
      if (isTagWhitespace(c) || c === 0x2f || c === 0x3e || c === 0x3d) break;
      i++;
    }
    const attrNameEnd = i;
    const isVid =
      attribute === null &&
      source.slice(nameStart, attrNameEnd).replace(LOWER_ASCII, (ch) => ch.toLowerCase()) ===
        VID_ATTRIBUTE;
    while (i < length && isTagWhitespace(source.charCodeAt(i))) i++;
    if (i >= length || source.charCodeAt(i) !== 0x3d) {
      if (isVid) attribute = { nameEnd: attrNameEnd, valueStart: null, valueEnd: null };
      continue;
    }
    i++;
    while (i < length && isTagWhitespace(source.charCodeAt(i))) i++;
    if (i >= length) break;
    c = source.charCodeAt(i);
    let valueStart: number;
    let valueEnd: number;
    if (c === 0x22 || c === 0x27) {
      const close = source.indexOf(source[i]!, i + 1);
      if (close === -1) break;
      valueStart = i + 1;
      valueEnd = close;
      i = close + 1;
    } else if (c === 0x3e) {
      valueStart = i;
      valueEnd = i;
    } else {
      valueStart = i;
      while (i < length) {
        c = source.charCodeAt(i);
        if (isTagWhitespace(c) || c === 0x3e) break;
        i++;
      }
      valueEnd = i;
    }
    if (isVid) attribute = { nameEnd: attrNameEnd, valueStart, valueEnd };
  }
  return { end: -1, attribute };
}

function vidAttribute(
  source: string,
  element: Element,
  nameEnd: number,
  tagEnd: number,
): { attribute: VidAttributeSpan | null; editable: boolean } {
  const parsed = element.attrs.find((a) => a.name === VID_ATTRIBUTE && !a.prefix);
  const scanned = scanStartTag(source, nameEnd);
  // Edits are only safe where the scan reproduces the tokenizer exactly: same tag end and the
  // same presence of the attribute. Otherwise keep what the parser reports, read-only.
  const editable =
    scanned.end === tagEnd && (scanned.attribute === null) === (parsed === undefined);
  if (!parsed) return { attribute: null, editable };
  if (!editable || scanned.attribute === null) {
    return {
      attribute: { value: parsed.value, nameEnd: -1, valueStart: null, valueEnd: null },
      editable: false,
    };
  }
  return { attribute: { value: parsed.value, ...scanned.attribute }, editable };
}

/**
 * Parses `html` as `<body>` content (HTML5 tree construction, never throws) and lists the
 * elements that carry vids, in document order.
 *
 * Elements without a start tag in the source (implicit `<tbody>`, implied `<html>`/`<body>`)
 * are skipped: they have no text to annotate. Formatting elements cloned by the adoption agency
 * algorithm share their start tag with the original and are listed once.
 */
export function collectVidElements(html: string): VidElement[] {
  const context = defaultTreeAdapter.createElement("body", htmlSpec.NS.HTML, []);
  const fragment = parseFragment(context, html, {
    sourceCodeLocationInfo: true,
    scriptingEnabled: true,
  });
  const elements: VidElement[] = [];
  const seenStarts = new Set<number>();

  // Iterative pre-order walk: deeply nested markup must not overflow the call stack.
  interface Frame {
    node: ParentNode;
    next: number;
    /** Element list index of the nearest eligible ancestor, and its depth. */
    parent: number;
    depth: number;
    previous: number;
    siblingIndex: number;
  }
  const stack: Frame[] = [
    { node: fragment, next: 0, parent: -1, depth: 0, previous: -1, siblingIndex: 0 },
  ];
  while (stack.length > 0) {
    const frame = stack[stack.length - 1]!;
    const child = frame.node.childNodes[frame.next++];
    if (child === undefined) {
      stack.pop();
      continue;
    }
    if (!isElement(child) || isExcluded(child)) continue;
    const startTag = child.sourceCodeLocation?.startTag;
    let self = frame.parent;
    let childDepth = frame.depth;
    if (startTag && !seenStarts.has(startTag.startOffset)) {
      seenStarts.add(startTag.startOffset);
      self = elements.length;
      childDepth = frame.depth + 1;
      const nameEnd = tagNameEnd(html, startTag.startOffset);
      elements.push({
        tagName: child.tagName,
        start: startTag.startOffset,
        end: startTag.endOffset,
        elementEnd: Math.max(
          startTag.endOffset,
          child.sourceCodeLocation?.endOffset ?? startTag.endOffset,
        ),
        nameEnd,
        ...vidAttribute(html, child, nameEnd, startTag.endOffset),
        parent: frame.parent,
        depth: frame.depth,
        previousSibling: frame.previous,
        nextSibling: -1,
        siblingIndex: frame.siblingIndex++,
        idAttribute: attributeValue(child, "id") || null,
        classNames: (attributeValue(child, "class") ?? "").split(WHITESPACE_RUN).filter(Boolean),
        ownText: ownTextOf(child),
      });
      if (frame.previous !== -1) elements[frame.previous]!.nextSibling = self;
      frame.previous = self;
    }
    stack.push({
      node: child,
      next: 0,
      parent: self,
      depth: childDepth,
      previous: -1,
      siblingIndex: 0,
    });
  }
  return elements;
}
