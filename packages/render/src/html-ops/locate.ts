import { collectVidElements, isValidVid } from "@virta/schema/vid";
import { defaultTreeAdapter, html as htmlSpec, parseFragment } from "parse5";
import type { DefaultTreeAdapterTypes } from "parse5";

export type Element = DefaultTreeAdapterTypes.Element;
type ChildNode = DefaultTreeAdapterTypes.ChildNode;
type ParentNode = DefaultTreeAdapterTypes.ParentNode;

export type HtmlOpErrorCode =
  /** No element carries the vid. */
  | "unknown-vid"
  /** Several elements carry the vid: the page must be normalized first. */
  | "duplicate-vid"
  /** A malformed argument: index out of range, invalid tag or attribute name, NUL in text. */
  | "invalid-argument"
  /** The element cannot take the operation (void, raw text, moved into itself). */
  | "invalid-target"
  /** Inserted markup that does not parse as complete elements in its destination. */
  | "invalid-html"
  /** The edit would not produce the intended tree, or the source cannot be edited safely. */
  | "unsafe-edit";

export class HtmlOpError extends Error {
  constructor(
    readonly code: HtmlOpErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "HtmlOpError";
  }
}

/** HTML elements without content or end tag. */
export const VOID_ELEMENTS: ReadonlySet<string> = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "keygen",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

/** HTML elements whose content is raw text or escapable raw text, not markup. */
export const TEXT_ONLY_ELEMENTS: ReadonlySet<string> = new Set([
  "iframe",
  "noembed",
  "noframes",
  "noscript",
  "plaintext",
  "script",
  "style",
  "textarea",
  "title",
  "xmp",
]);

/** HTML elements whose text keeps its line breaks and indentation as written. */
const PREFORMATTED_ELEMENTS: ReadonlySet<string> = new Set([
  "listing",
  "plaintext",
  "pre",
  "textarea",
]);

/** Whether the node, or one of its ancestors, keeps whitespace as written. */
export function isPreformatted(node: ParentNode | null): boolean {
  for (let current = node; current && "tagName" in current; current = current.parentNode) {
    if (current.namespaceURI === htmlSpec.NS.HTML && PREFORMATTED_ELEMENTS.has(current.tagName)) {
      return true;
    }
  }
  return false;
}

/** Elements whose start tag drops a line break that immediately follows it. */
export function dropsLeadingNewline(node: ParentNode | null): node is Element {
  return (
    node !== null &&
    "tagName" in node &&
    node.namespaceURI === htmlSpec.NS.HTML &&
    (node.tagName === "pre" || node.tagName === "listing" || node.tagName === "textarea")
  );
}

/**
 * Number of distinct element start tags in `[from, to)` once `html` is parsed as body content:
 * a start tag the parser ignores (e.g. `<span>` inside `<select>`) is not counted.
 */
export function countElementStarts(html: string, from: number, to: number): number {
  return [...elementsByStart(html).keys()].filter((start) => start >= from && start < to).length;
}

/** An element of the page addressed by its vid, with the source offsets ops edit. */
export interface LocatedElement {
  vid: string;
  tagName: string;
  namespace: htmlSpec.NS;
  node: Element;
  /** Offset of `<` of the start tag. */
  start: number;
  /** Offset just after the start tag's `>`: where the content starts. */
  startTagEnd: number;
  /** Offset just after the tag name. */
  nameEnd: number;
  /** Where the content ends: the end tag's `<`, or where the parser closed the element. */
  contentEnd: number;
  /** Offset just after the element: after its end tag, or where the parser closed it. */
  end: number;
  /** Whether re-tokenizing the start tag agrees with the parser (see `collectVidElements`). */
  editable: boolean;
  /** Vid of the nearest ancestor addressed by a vid, `null` for the body. */
  parent: string | null;
  /** Vids of the nearest descendants addressed by a vid, in document order. */
  children: string[];
}

/**
 * The page `html` as a tree of the elements addressed by vid. Elements without a valid vid, and
 * elements sharing their vid with another one, are transparent: their descendants attach to the
 * nearest addressed ancestor.
 */
export interface LocatedTree {
  html: string;
  elements: Map<string, LocatedElement>;
  /** Vids of the top-level addressed elements, in document order. */
  roots: string[];
  /** Vids carried by more than one element. */
  duplicates: Set<string>;
}

function isElement(node: ChildNode): node is Element {
  return "tagName" in node;
}

export function isHtmlElement(element: { namespace: htmlSpec.NS }): boolean {
  return element.namespace === htmlSpec.NS.HTML;
}

/** Parse options shared with `collectVidElements`, so both see the same tree. */
export const PARSE_OPTIONS = { sourceCodeLocationInfo: true, scriptingEnabled: true } as const;

export function bodyContext(): Element {
  return defaultTreeAdapter.createElement("body", htmlSpec.NS.HTML, []);
}

/** Parsed elements by the offset of their start tag (the first one, for adoption agency clones). */
function elementsByStart(html: string): Map<number, Element> {
  const byStart = new Map<number, Element>();
  const stack: ParentNode[] = [parseFragment(bodyContext(), html, PARSE_OPTIONS)];
  while (stack.length > 0) {
    const node = stack.pop()!;
    for (const child of node.childNodes) {
      if (!isElement(child)) continue;
      const start = child.sourceCodeLocation?.startTag?.startOffset;
      if (start !== undefined && !byStart.has(start)) byStart.set(start, child);
      stack.push(child);
    }
  }
  return byStart;
}

/**
 * Locates the elements of a page `html` (body content) by vid, with the same element scope and
 * parsing as the vid normalizer (`collectVidElements`).
 */
export function locate(html: string): LocatedTree {
  const list = collectVidElements(html);
  const counts = new Map<string, number>();
  const vids = list.map((element) => {
    const value = element.attribute?.value;
    if (value === undefined || !isValidVid(value)) return null;
    counts.set(value, (counts.get(value) ?? 0) + 1);
    return value;
  });
  const duplicates = new Set([...counts].filter(([, n]) => n > 1).map(([vid]) => vid));
  const addressed = (index: number): string | null => {
    const vid = vids[index];
    return vid && !duplicates.has(vid) ? vid : null;
  };

  const nodes = elementsByStart(html);
  const elements = new Map<string, LocatedElement>();
  const roots: string[] = [];
  list.forEach((element, index) => {
    const vid = addressed(index);
    const node = nodes.get(element.start);
    if (vid === null || !node) return;
    let parentIndex = element.parent;
    while (parentIndex !== -1 && addressed(parentIndex) === null) {
      parentIndex = list[parentIndex]!.parent;
    }
    const parent = parentIndex === -1 ? null : addressed(parentIndex);
    const location = node.sourceCodeLocation;
    elements.set(vid, {
      vid,
      tagName: node.tagName,
      namespace: node.namespaceURI,
      node,
      start: element.start,
      startTagEnd: element.end,
      nameEnd: element.nameEnd,
      contentEnd: Math.max(
        element.end,
        location?.endTag?.startOffset ?? location?.endOffset ?? element.elementEnd,
      ),
      end: element.elementEnd,
      editable: element.editable,
      parent,
      children: [],
    });
    if (parent === null) roots.push(vid);
    else elements.get(parent)?.children.push(vid);
  });
  return { html, elements, roots, duplicates };
}

/** The element carrying `vid`; fails when none or several elements carry it. */
export function locateVid(tree: LocatedTree, vid: string): LocatedElement {
  if (tree.duplicates.has(vid)) throw new HtmlOpError("duplicate-vid", `Duplicate vid: ${vid}`);
  const element = tree.elements.get(vid);
  if (!element) throw new HtmlOpError("unknown-vid", `Unknown vid: ${vid}`);
  return element;
}

/** Children of a parent, `null` standing for the body. */
export function childrenOf(tree: LocatedTree, parent: string | null): string[] {
  return parent === null ? tree.roots : locateVid(tree, parent).children;
}

/** The text content of a parsed element, as `Node.textContent` reads it. */
export function textContent(node: Element): string {
  let text = "";
  const stack: ChildNode[] = [...node.childNodes].reverse();
  while (stack.length > 0) {
    const child = stack.pop()!;
    if (child.nodeName === "#text") text += (child as DefaultTreeAdapterTypes.TextNode).value;
    else if (isElement(child)) stack.push(...[...child.childNodes].reverse());
  }
  return text;
}

/**
 * Indentation of the line holding `[start, end)` when the range sits alone on its line(s):
 * only spaces and tabs before it and up to the next line break after it. `null` otherwise.
 */
export function ownLineIndent(html: string, start: number, end: number): string | null {
  const lineStart = html.lastIndexOf("\n", start - 1) + 1;
  const indent = html.slice(lineStart, start);
  if (!/^[ \t]*$/.test(indent)) return null;
  const lineEnd = html.indexOf("\n", end);
  const rest = html.slice(end, lineEnd === -1 ? html.length : lineEnd);
  return /^[ \t\r]*$/.test(rest) ? indent : null;
}
