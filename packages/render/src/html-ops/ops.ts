import { applyEdits, collectVidElements, normalizeVids, VID_ATTRIBUTE } from "@virta/schema/vid";
import { defaultTreeAdapter, parseFragment } from "parse5";
import { escapeHtmlAttribute, escapeHtmlText } from "../escape";
import { locateAttributes, removalEdit as removeAttributeSpan, valueEdit } from "../html";
import {
  bodyContext,
  childrenOf,
  countElementStarts,
  dropsLeadingNewline,
  HtmlOpError,
  isHtmlElement,
  isPreformatted,
  locate,
  locateVid,
  ownLineIndent,
  PARSE_OPTIONS,
  TEXT_ONLY_ELEMENTS,
  textContent,
  VOID_ELEMENTS,
} from "./locate";
import type { Element, LocatedElement, LocatedTree } from "./locate";
import type { TextEdit } from "@virta/schema/vid";
import type { DefaultTreeAdapterTypes } from "parse5";

type ChildNode = DefaultTreeAdapterTypes.ChildNode;

/*
 * Structure and content operations of the visual editor on a page `html` (body content),
 * addressed by vid. Every operation returns the new text and the minimal edits against the input
 * (sorted, non-overlapping: `applyEdits(input, edits)` gives the new text; on a `Y.Text`, apply
 * them back to front). Only the touched element's text changes, plus at most the indentation and
 * line break around it; existing vids are kept, new elements get vids through the normalizer.
 *
 * Children and indices count the elements addressed by vid (see `LocatedTree`), `null` standing
 * for the body. Each result is re-parsed and checked against the intended tree before it is
 * returned: an edit that would not parse as intended (e.g. a `<div>` inserted into a `<p>`)
 * fails with `unsafe-edit` instead of producing a different page.
 */

export interface HtmlOpResult {
  html: string;
  edits: TextEdit[];
  /** Vids of the top-level elements the operation created, in document order. */
  created: string[];
}

export interface HtmlOpOptions {
  /** Vid generator for new elements, injectable for deterministic tests. */
  generateVid?: () => string;
}

const ATTRIBUTE_NAME = /^[A-Za-z_:][A-Za-z0-9_.:-]*$/;
const TAG_NAME = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
/** Elements whose start tag drops a line break that immediately follows it. */
const LEADING_NEWLINE_ELEMENTS: ReadonlySet<string> = new Set(["pre", "listing", "textarea"]);
/** Tags a wrapper may not use: no content, special parsing, or document structure. */
const UNWRAPPABLE: ReadonlySet<string> = new Set([
  ...VOID_ELEMENTS,
  ...TEXT_ONLY_ELEMENTS,
  "body",
  "frameset",
  "head",
  "html",
  "template",
]);
const TAG_LIKE = /<[A-Za-z/!?]/;
/** Anything but ASCII whitespace, the only whitespace the HTML parser treats as such. */
const NON_SPACE = /[^\t\n\f\r ]/;
/** Contexts where the parser moves non-whitespace text out of the element (foster parenting). */
const FOSTER_PARENTING: ReadonlySet<string> = new Set([
  "colgroup",
  "table",
  "tbody",
  "tfoot",
  "thead",
  "tr",
]);

function noChange(html: string): HtmlOpResult {
  return { html, edits: [], created: [] };
}

function sortEdits(edits: TextEdit[]): TextEdit[] {
  return edits.sort((a, b) => a.index - b.index || a.deleteCount - b.deleteCount);
}

function assertContainer(element: LocatedElement | null): void {
  if (!element) return;
  if (isHtmlElement(element) && VOID_ELEMENTS.has(element.tagName)) {
    throw new HtmlOpError("invalid-target", `<${element.tagName}> cannot have content`);
  }
  if (isHtmlElement(element) && TEXT_ONLY_ELEMENTS.has(element.tagName)) {
    throw new HtmlOpError("invalid-target", `<${element.tagName}> cannot contain elements`);
  }
  if (!element.editable || element.contentEnd < element.startTagEnd) {
    throw new HtmlOpError("unsafe-edit", `Element ${element.vid} cannot be edited safely`);
  }
}

function assertIndex(index: number, max: number): void {
  if (!Number.isInteger(index) || index < 0 || index > max) {
    throw new HtmlOpError("invalid-argument", `Index ${index} out of range 0..${max}`);
  }
}

/**
 * Removes an element: with its whole line when it sits alone on it, so no blank line is left
 * behind; the element alone otherwise, and always inside preformatted text. When the element
 * follows `<pre>` directly, a line break after it stays visible.
 */
function removalEdit(html: string, element: LocatedElement): TextEdit {
  const parentNode = element.node.parentNode;
  const indent = isPreformatted(parentNode)
    ? null
    : ownLineIndent(html, element.start, element.end);
  let from = element.start;
  let to = element.end;
  if (indent !== null) {
    from = element.start - indent.length;
    const nextBreak = html.indexOf("\n", element.end);
    if (nextBreak !== -1) to = nextBreak + 1;
    else [from, to] = [from > 0 ? from - 1 : from, html.length];
  }
  const lineBreak = /^\r?\n/.exec(html.slice(to, to + 2))?.[0];
  const keepNewline =
    lineBreak !== undefined &&
    dropsLeadingNewline(parentNode) &&
    from === parentNode.sourceCodeLocation?.startTag?.endOffset;
  return { index: from, deleteCount: to - from, insert: keepNewline ? lineBreak : "" };
}

/**
 * Inserts `markup` among `children` (vids of the parent's children, without the element being
 * moved) at `index`. Markup placed before or after a sibling that sits alone on its line goes
 * on a line of its own with the same indentation.
 */
function insertionEdit(
  tree: LocatedTree,
  parent: LocatedElement | null,
  children: readonly string[],
  index: number,
  markup: string,
): TextEdit {
  const { html } = tree;
  const pre = parent !== null && isPreformatted(parent.node);
  const indentOf = (sibling: LocatedElement) =>
    pre ? null : ownLineIndent(html, sibling.start, sibling.end);
  let edit: TextEdit | null = null;
  const next = children[index];
  if (next !== undefined) {
    const sibling = locateVid(tree, next);
    const indent = indentOf(sibling);
    const insert = indent === null ? markup : `${markup}\n${indent}`;
    edit = { index: sibling.start, deleteCount: 0, insert };
  }
  const contentEnd = parent ? parent.contentEnd : html.length;
  const previous = children.at(-1);
  if (!edit && previous !== undefined) {
    const sibling = locateVid(tree, previous);
    const indent = indentOf(sibling);
    if (indent !== null && !NON_SPACE.test(html.slice(sibling.end, contentEnd))) {
      edit = { index: sibling.end, deleteCount: 0, insert: `\n${indent}${markup}` };
    }
  }
  edit ??= { index: contentEnd, deleteCount: 0, insert: markup };
  // The parser drops a line break right after `<pre>`: double it so the markup keeps it.
  if (
    parent &&
    dropsLeadingNewline(parent.node) &&
    edit.index === parent.startTagEnd &&
    edit.insert.startsWith("\n")
  ) {
    edit.insert = `\n${edit.insert}`;
  }
  return edit;
}

/** Where the inserted text of each edit lies once the edits are applied. */
function insertedRanges(edits: readonly TextEdit[]): [number, number][] {
  let shift = 0;
  return edits.map((edit) => {
    const start = edit.index + shift;
    shift += edit.insert.length - edit.deleteCount;
    return [start, start + edit.insert.length];
  });
}

/**
 * Edits the inserted strings with changes expressed against the text where they are applied,
 * keeping only the changes that fall inside inserted text.
 */
function editInserts(
  edits: readonly TextEdit[],
  changes: readonly TextEdit[],
  onOutside?: () => void,
): TextEdit[] {
  const ranges = insertedRanges(edits);
  const inserts = edits.map((edit) => edit.insert);
  for (const change of [...changes].sort((a, b) => b.index - a.index)) {
    const k = ranges.findIndex(
      ([start, end]) => change.index >= start && change.index + change.deleteCount <= end,
    );
    if (k === -1) {
      onOutside?.();
      continue;
    }
    const local = change.index - ranges[k]![0];
    inserts[k] =
      inserts[k]!.slice(0, local) + change.insert + inserts[k]!.slice(local + change.deleteCount);
  }
  return edits.map((edit, k) => ({ ...edit, insert: inserts[k]! }));
}

/**
 * Gives fresh vids to every element in inserted text, through the normalizer: vids written in
 * the inserted markup are cleared first (a pasted or copied vid, or one of a deleted element,
 * would otherwise attach existing references and managed styles to the new element). Only the
 * normalizer edits inside the inserted text are kept, so the rest of the page is untouched.
 */
function withVids(html: string, edits: TextEdit[], options: HtmlOpOptions): TextEdit[] {
  const ranges = insertedRanges(edits);
  const inside = (offset: number) => ranges.some(([start, end]) => offset >= start && offset < end);
  const clears: TextEdit[] = [];
  const inserted = applyEdits(html, edits);
  for (const element of collectVidElements(inserted)) {
    if (!inside(element.start) || element.attribute === null) continue;
    if (!element.editable) {
      throw new HtmlOpError("invalid-html", "Inserted start tag cannot be edited safely");
    }
    const { valueStart, valueEnd } = element.attribute;
    if (valueStart !== null && valueEnd !== null && valueEnd > valueStart) {
      // An unquoted value cannot just be emptied: the next attribute would become the value.
      const quote = inserted[valueStart - 1];
      const quoted = (quote === '"' || quote === "'") && inserted[valueEnd] === quote;
      clears.push({
        index: valueStart,
        deleteCount: valueEnd - valueStart,
        insert: quoted ? "" : '""',
      });
    }
  }
  const cleared = editInserts(edits, clears);
  const normalized = normalizeVids(applyEdits(html, cleared), html, {
    generateVid: options.generateVid,
  });
  return editInserts(cleared, normalized.edits);
}

/** A copy of an element's source without the `id` attributes of the element and its descendants. */
function copyWithoutIds(html: string, element: LocatedElement): string {
  const edits = new Map<number, TextEdit>();
  const stack: Element[] = [element.node];
  while (stack.length > 0) {
    const node = stack.pop()!;
    for (const child of node.childNodes) if ("tagName" in child) stack.push(child);
    const tag = node.sourceCodeLocation?.startTag;
    if (!tag || tag.startOffset < element.start || tag.endOffset > element.end) continue;
    if (!node.attrs.some((attr) => attr.name === "id" && !attr.prefix)) continue;
    const located = locateAttributes(html, node, tag.startOffset, tag.endOffset);
    if (!located)
      throw new HtmlOpError("unsafe-edit", "A copied start tag cannot be edited safely");
    for (const span of located.get("id")?.spans ?? []) {
      const edit = removeAttributeSpan(html, span);
      edits.set(edit.index, { ...edit, index: edit.index - element.start });
    }
  }
  const sorted = [...edits.values()].sort((a, b) => a.index - b.index);
  return applyEdits(html.slice(element.start, element.end), sorted);
}

/**
 * Whether text joined at an edit boundary could form markup it did not form before: a `<`
 * meeting a tag name, or a character reference completed by the text that follows.
 */
function joins(left: string, right: string): boolean {
  if (left === "" || right === "") return false;
  if (left.endsWith("<") && /^[A-Za-z/!?]/.test(right)) return true;
  return /&#?[A-Za-z0-9]*$/.test(left) && /^[#A-Za-z0-9;]/.test(right);
}

function assertJunctions(html: string, edits: readonly TextEdit[]): void {
  for (const edit of edits) {
    const left = html.slice(Math.max(0, edit.index - 40), edit.index);
    const right = html.slice(edit.index + edit.deleteCount, edit.index + edit.deleteCount + 40);
    const merges =
      edit.insert === ""
        ? joins(left, right)
        : joins(left, edit.insert) || joins(edit.insert, right);
    if (merges) throw unsafe();
  }
}

/** Children lists keyed by parent vid (`""` for the body), as the tree is before the edit. */
type Shape = Map<string, string[]>;

function shapeOf(tree: LocatedTree): Shape {
  const shape: Shape = new Map([["", [...tree.roots]]]);
  for (const [vid, element] of tree.elements) shape.set(vid, [...element.children]);
  return shape;
}

function dropSubtree(shape: Shape, vid: string): void {
  for (const child of shape.get(vid) ?? []) dropSubtree(shape, child);
  shape.delete(vid);
}

/** The tree restricted to `keep`: each kept element under its nearest kept ancestor. */
function projectShape(tree: LocatedTree, keep: (vid: string) => boolean): Shape {
  const shape: Shape = new Map([["", []]]);
  const visit = (vid: string, parent: string): void => {
    let next = parent;
    if (keep(vid)) {
      shape.get(parent)!.push(vid);
      shape.set(vid, []);
      next = vid;
    }
    for (const child of tree.elements.get(vid)!.children) visit(child, next);
  };
  for (const root of tree.roots) visit(root, "");
  return shape;
}

function sameShape(a: Shape, b: Shape): boolean {
  if (a.size !== b.size) return false;
  for (const [key, list] of a) {
    const other = b.get(key);
    if (!other || other.length !== list.length || list.some((v, i) => other[i] !== v)) return false;
  }
  return true;
}

/** Where new elements must appear among the target parent's children. */
type Placement =
  | { kind: "none" }
  | { kind: "insert"; parent: string | null; index: number }
  | { kind: "after"; parent: string | null; vid: string }
  | { kind: "wrap"; parent: string | null; vid: string };

interface Expectation {
  shape: Shape;
  placement: Placement;
  /** Structural edits: text on both sides of each edit must not merge into markup. */
  structural?: boolean;
  /** Element start tags the single inserted text must hold once parsed in the page. */
  insertedElements?: number;
  /** Extra check on the edited element in the new tree. */
  check?: (after: LocatedTree) => boolean;
}

function unsafe(): HtmlOpError {
  return new HtmlOpError("unsafe-edit", "The edit does not produce the intended tree");
}

/** Applies the edits and verifies the new tree against the expectation. */
function finish(before: LocatedTree, edits: TextEdit[], expected: Expectation): HtmlOpResult {
  if (edits.length === 0) return noChange(before.html);
  sortEdits(edits);
  for (let i = 1; i < edits.length; i++) {
    const previous = edits[i - 1]!;
    if (previous.index + previous.deleteCount > edits[i]!.index) throw unsafe();
  }
  if (expected.structural) assertJunctions(before.html, edits);
  const html = applyEdits(before.html, edits);
  if (expected.insertedElements !== undefined) {
    const [[from, to]] = insertedRanges(edits) as [[number, number]];
    if (countElementStarts(html, from, to) !== expected.insertedElements) throw unsafe();
  }
  const after = locate(html);
  const old = (vid: string) => expected.shape.has(vid);
  if (!sameShape(projectShape(after, old), expected.shape)) throw unsafe();
  if ([...after.duplicates].some((vid) => !before.duplicates.has(vid))) throw unsafe();

  const created: string[] = [];
  for (const [vid, element] of after.elements) {
    if (old(vid)) continue;
    if (element.parent === null || old(element.parent)) created.push(vid);
  }
  const { placement } = expected;
  if (placement.kind === "none") {
    if (after.elements.size !== expected.shape.size - 1) throw unsafe();
  } else {
    const wrapped = placement.kind === "wrap" ? placement.vid : null;
    // Old elements never end up inside new ones, except the wrapped element in its wrapper.
    for (const vid of expected.shape.keys()) {
      if (vid === "" || vid === wrapped) continue;
      const parent = after.elements.get(vid)!.parent;
      if (parent !== null && !old(parent)) throw unsafe();
    }
    const list = expected.shape.get(placement.parent ?? "")!;
    let intended: string[];
    if (placement.kind === "insert") {
      intended = [...list.slice(0, placement.index), ...created, ...list.slice(placement.index)];
    } else {
      if (created.length !== 1) throw unsafe();
      const at = list.indexOf(placement.vid);
      intended =
        placement.kind === "after"
          ? [...list.slice(0, at + 1), created[0]!, ...list.slice(at + 1)]
          : [...list.slice(0, at), created[0]!, ...list.slice(at + 1)];
      if (placement.kind === "wrap") {
        const children = after.elements.get(created[0]!)!.children;
        if (children.length !== 1 || children[0] !== placement.vid) throw unsafe();
      }
    }
    const actual = childrenOf(after, placement.parent);
    if (actual.length !== intended.length || actual.some((v, i) => intended[i] !== v)) {
      throw unsafe();
    }
  }
  if (expected.check && !expected.check(after)) throw unsafe();
  return { html, edits, created };
}

/**
 * Checks that markup parses into complete nodes in the parent's context, with nothing dropped
 * or moved by the parser, and returns the number of its element start tags.
 */
function assertMarkup(markup: string, parent: LocatedElement | null): number {
  const context = parent
    ? defaultTreeAdapter.createElement(parent.tagName, parent.node.namespaceURI, [])
    : bodyContext();
  const fragment = parseFragment(context, markup, PARSE_OPTIONS);
  const invalid = () => new HtmlOpError("invalid-html", "Markup does not parse as complete nodes");
  /** Checks that `nodes` cover the markup from `cursor` on, and returns where they end. */
  const cover = (nodes: ChildNode[], from: number, rawText: boolean): number => {
    let cursor = from;
    for (const node of nodes) {
      const location = node.sourceCodeLocation;
      if ("tagName" in node && !node.sourceCodeLocation?.startTag) {
        // Implied by the parser (e.g. `<tbody>` around a `<tr>`): only its children are written.
        cursor = cover(node.childNodes, cursor, false);
        continue;
      }
      if (!location || location.startOffset !== cursor) throw invalid();
      if ("tagName" in node) {
        const { startTag, endTag } = node.sourceCodeLocation!;
        // Closed by the end of the markup: in the page it would swallow the following siblings.
        const html = isHtmlElement({ namespace: node.namespaceURI });
        const complete =
          endTag !== undefined ||
          (html ? VOID_ELEMENTS.has(node.tagName) : markup[startTag!.endOffset - 2] === "/");
        if (!complete && location.endOffset === markup.length) throw invalid();
        if (node.tagName === "template") {
          if (!endTag) throw invalid();
        } else {
          const text = html && TEXT_ONLY_ELEMENTS.has(node.tagName);
          const end = cover(node.childNodes, startTag!.endOffset, text);
          if (end !== (endTag?.startOffset ?? location.endOffset)) throw invalid();
        }
      } else if (node.nodeName === "#text" && !rawText) {
        // A tag the parser dropped (e.g. a stray end tag) leaves its text inside a text node.
        if (TAG_LIKE.test(markup.slice(location.startOffset, location.endOffset))) throw invalid();
      }
      cursor = location.endOffset;
    }
    return cursor;
  };
  if (cover(fragment.childNodes, 0, false) !== markup.length) throw invalid();
  if (parent && isHtmlElement(parent) && FOSTER_PARENTING.has(parent.tagName)) {
    for (const node of fragment.childNodes) {
      // Decoded text: `&nbsp;` is not whitespace to the parser either.
      if (
        node.nodeName === "#text" &&
        NON_SPACE.test((node as DefaultTreeAdapterTypes.TextNode).value)
      ) {
        throw new HtmlOpError(
          "invalid-html",
          `Text cannot be placed directly in <${parent.tagName}>`,
        );
      }
    }
  }
  let elements = 0;
  const stack: ChildNode[] = [...fragment.childNodes];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (!("tagName" in node)) continue;
    if (node.sourceCodeLocation?.startTag) elements++;
    stack.push(...node.childNodes);
  }
  return elements;
}

/**
 * Replaces the content of an element with text, as `textContent` does: child elements are
 * removed. Line breaks are normalized to LF.
 */
export function setText(html: string, vid: string, text: string): HtmlOpResult {
  const tree = locate(html);
  const element = locateVid(tree, vid);
  if (isHtmlElement(element) && VOID_ELEMENTS.has(element.tagName)) {
    throw new HtmlOpError("invalid-target", `<${element.tagName}> cannot have content`);
  }
  if (
    isHtmlElement(element) &&
    TEXT_ONLY_ELEMENTS.has(element.tagName) &&
    element.tagName !== "textarea"
  ) {
    throw new HtmlOpError("invalid-target", `<${element.tagName}> content is not text`);
  }
  if (text.includes("\0")) throw new HtmlOpError("invalid-argument", "Text contains NUL");
  const value = text.replace(/\r\n?/g, "\n");
  let insert = escapeHtmlText(value);
  if (
    isHtmlElement(element) &&
    LEADING_NEWLINE_ELEMENTS.has(element.tagName) &&
    value.startsWith("\n")
  ) {
    insert = `\n${insert}`;
  }
  const { startTagEnd, contentEnd } = element;
  if (html.slice(startTagEnd, contentEnd) === insert) return noChange(html);
  const shape = shapeOf(tree);
  for (const child of element.children) dropSubtree(shape, child);
  shape.set(vid, []);
  return finish(tree, [{ index: startTagEnd, deleteCount: contentEnd - startTagEnd, insert }], {
    shape,
    placement: { kind: "none" },
    check: (after) => textContent(after.elements.get(vid)!.node) === value,
  });
}

function attributeTarget(html: string, vid: string, name: string) {
  if (!ATTRIBUTE_NAME.test(name)) {
    throw new HtmlOpError("invalid-argument", `Invalid attribute name: ${name}`);
  }
  const key = name.toLowerCase();
  if (key === VID_ATTRIBUTE) {
    throw new HtmlOpError("invalid-argument", `${VID_ATTRIBUTE} is managed by the normalizer`);
  }
  const tree = locate(html);
  const element = locateVid(tree, vid);
  const located = element.editable
    ? locateAttributes(html, element.node, element.start, element.startTagEnd)
    : null;
  if (!located) throw new HtmlOpError("unsafe-edit", `Start tag of ${vid} cannot be edited safely`);
  return { tree, element, located, key };
}

function attributeValue(node: Element, key: string): string | undefined {
  return node.attrs.find((a) => (a.prefix ? `${a.prefix}:${a.name}` : a.name).toLowerCase() === key)
    ?.value;
}

/** Sets an attribute: the value span is replaced, or the attribute is added after the last one. */
export function setAttribute(html: string, vid: string, name: string, value: string): HtmlOpResult {
  if (value.includes("\0")) throw new HtmlOpError("invalid-argument", "Value contains NUL");
  const normalized = value.replace(/\r\n?/g, "\n");
  const { tree, element, located, key } = attributeTarget(html, vid, name);
  const existing = located.get(key);
  if (existing?.value === normalized) return noChange(html);
  let edit: TextEdit;
  if (existing) {
    edit = valueEdit(existing.spans[0]!, normalized);
  } else {
    let index = element.nameEnd;
    for (const { spans } of located.values()) {
      for (const span of spans) index = Math.max(index, span.valueSpanEnd);
    }
    edit = { index, deleteCount: 0, insert: ` ${name}="${escapeHtmlAttribute(normalized)}"` };
  }
  return finish(tree, [edit], {
    shape: shapeOf(tree),
    placement: { kind: "none" },
    check: (after) => attributeValue(after.elements.get(vid)!.node, key) === normalized,
  });
}

/** Removes an attribute (every occurrence written in the start tag). */
export function removeAttribute(html: string, vid: string, name: string): HtmlOpResult {
  const { tree, located, key } = attributeTarget(html, vid, name);
  const existing = located.get(key);
  if (!existing) return noChange(html);
  return finish(
    tree,
    existing.spans.map((span) => removeAttributeSpan(html, span)),
    {
      shape: shapeOf(tree),
      placement: { kind: "none" },
      check: (after) => attributeValue(after.elements.get(vid)!.node, key) === undefined,
    },
  );
}

/**
 * Inserts markup as children of `parentVid` (`null`: the body) before the child at `index`
 * (`index === children.length` appends). The markup must parse as complete nodes in the parent.
 */
export function insert(
  html: string,
  parentVid: string | null,
  index: number,
  markup: string,
  options: HtmlOpOptions = {},
): HtmlOpResult {
  const tree = locate(html);
  const parent = parentVid === null ? null : locateVid(tree, parentVid);
  assertContainer(parent);
  const children = childrenOf(tree, parentVid);
  assertIndex(index, children.length);
  if (markup === "") return noChange(html);
  const elements = assertMarkup(markup, parent);
  const edits = withVids(html, [insertionEdit(tree, parent, children, index, markup)], options);
  return finish(tree, edits, {
    shape: shapeOf(tree),
    placement: { kind: "insert", parent: parentVid, index },
    structural: true,
    insertedElements: elements,
  });
}

/**
 * Inserts a copy of the element right after it. The original keeps its vids; the copy gets new
 * ones. The copy has no `id` attributes, so ids stay unique: references inside the copy (`for`,
 * `aria-*`, `href="#..."`) keep pointing at the original's elements.
 */
export function duplicate(html: string, vid: string, options: HtmlOpOptions = {}): HtmlOpResult {
  const tree = locate(html);
  const element = locateVid(tree, vid);
  const copy = copyWithoutIds(html, element);
  const indent = isPreformatted(element.node.parentNode)
    ? null
    : ownLineIndent(html, element.start, element.end);
  const edit: TextEdit = {
    index: element.end,
    deleteCount: 0,
    insert: indent === null ? copy : `\n${indent}${copy}`,
  };
  return finish(tree, withVids(html, [edit], options), {
    shape: shapeOf(tree),
    placement: { kind: "after", parent: element.parent, vid },
    structural: true,
    insertedElements: countElementStarts(html, element.start, element.end),
  });
}

/** Removes the element, and its line when it sits alone on it. */
export function remove(html: string, vid: string): HtmlOpResult {
  const tree = locate(html);
  const removal = removalEdit(html, locateVid(tree, vid));
  const shape = shapeOf(tree);
  const parent = tree.elements.get(vid)!.parent ?? "";
  shape.set(
    parent,
    shape.get(parent)!.filter((child) => child !== vid),
  );
  dropSubtree(shape, vid);
  return finish(tree, [removal], { shape, placement: { kind: "none" }, structural: true });
}

/** Wraps the element in a new `<tag>` container, which gets a vid. */
export function wrap(
  html: string,
  vid: string,
  tag: string,
  options: HtmlOpOptions = {},
): HtmlOpResult {
  if (!TAG_NAME.test(tag) || UNWRAPPABLE.has(tag)) {
    throw new HtmlOpError("invalid-argument", `Invalid wrapper tag: ${tag}`);
  }
  const tree = locate(html);
  const element = locateVid(tree, vid);
  const edits = withVids(
    html,
    [
      { index: element.start, deleteCount: 0, insert: `<${tag}>` },
      { index: element.end, deleteCount: 0, insert: `</${tag}>` },
    ],
    options,
  );
  return finish(tree, edits, {
    shape: shapeOf(tree),
    placement: { kind: "wrap", parent: element.parent, vid },
    structural: true,
  });
}

/**
 * Moves the element under `parentVid` (`null`: the body) to `index`, counted among the
 * destination's children once the element is taken out. The element keeps its text and vids.
 */
export function moveTo(
  html: string,
  vid: string,
  parentVid: string | null,
  index: number,
): HtmlOpResult {
  const tree = locate(html);
  const element = locateVid(tree, vid);
  const parent = parentVid === null ? null : locateVid(tree, parentVid);
  for (let p: string | null = parentVid; p !== null; p = tree.elements.get(p)!.parent) {
    if (p === vid) throw new HtmlOpError("invalid-target", "An element cannot move into itself");
  }
  assertContainer(parent);
  const siblings = childrenOf(tree, parentVid).filter((child) => child !== vid);
  assertIndex(index, siblings.length);
  if (element.parent === parentVid && childrenOf(tree, parentVid).indexOf(vid) === index) {
    return noChange(html);
  }
  const removal = removalEdit(html, element);
  const [from, to] = [removal.index, removal.index + removal.deleteCount];
  const insertion = insertionEdit(
    tree,
    parent,
    siblings,
    index,
    html.slice(element.start, element.end),
  );
  if (insertion.index > from && insertion.index < to) throw unsafe();

  const shape = shapeOf(tree);
  const source = element.parent ?? "";
  shape.set(
    source,
    shape.get(source)!.filter((child) => child !== vid),
  );
  shape.get(parentVid ?? "")!.splice(index, 0, vid);
  return finish(tree, [removal, insertion], {
    shape,
    placement: { kind: "none" },
    structural: true,
  });
}

function moveBy(html: string, vid: string, step: -1 | 1): HtmlOpResult {
  const tree = locate(html);
  const { parent } = locateVid(tree, vid);
  const siblings = childrenOf(tree, parent);
  const target = siblings.indexOf(vid) + step;
  if (target < 0 || target >= siblings.length) return noChange(html);
  return moveTo(html, vid, parent, target);
}

/** Swaps the element with its previous sibling; no change for a first child. */
export function moveUp(html: string, vid: string): HtmlOpResult {
  return moveBy(html, vid, -1);
}

/** Swaps the element with its next sibling; no change for a last child. */
export function moveDown(html: string, vid: string): HtmlOpResult {
  return moveBy(html, vid, 1);
}
