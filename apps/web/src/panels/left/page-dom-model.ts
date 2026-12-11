import { locate } from "@virta/render/html-ops";
import { MANAGED_CLASS_PREFIX } from "@virta/render/managed-css";
import type { LayerRow } from "./layers-model";
import type { IconName } from "../../ui";

/*
 * The element tree of a page shown in the Layers tab while one of its frames is in edit mode
 * (mock sidebar.js `.sb-layer--el` rows): the elements of the page source that carry a vid,
 * nested as written. It is read from the source, not from the rendered frame, so it shows what
 * the visual editor can address.
 */

export type DomElement = {
  vid: string;
  tag: string;
  /** `tag.class “text”`: the tag, its first own class, and the text of an element without children. */
  label: string;
  parent: string | null;
  children: readonly string[];
};

export type DomTree = { roots: readonly string[]; elements: ReadonlyMap<string, DomElement> };

/** A row of the element tree, under the frame row. */
export type DomRow = {
  kind: "element";
  /** Unique among the Layers rows: `<frameId>:<vid>`. */
  id: string;
  frameId: string;
  vid: string;
  tag: string;
  label: string;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
};

/** Longest text a label quotes before cutting it with an ellipsis. */
const LABEL_TEXT = 24;
const TEXT_TAGS = /^(h[1-6]|p|span|b|strong|a|dt|dd|label|em|small|li)$/;
const CONTROL_TAGS = /^(input|select|textarea|button|output)$/;

/** The element tree of a page source; null when it does not parse. */
export function readDomTree(html: string): DomTree | null {
  let tree: ReturnType<typeof locate>;
  try {
    tree = locate(html);
  } catch {
    return null;
  }
  const elements = new Map<string, DomElement>();
  for (const [vid, element] of tree.elements) {
    const own =
      element.node.attrs
        .find((attr) => attr.name === "class")
        ?.value.split(/\s+/)
        .find((name) => name !== "" && !name.startsWith(MANAGED_CLASS_PREFIX)) ?? null;
    const leaf = !element.node.childNodes.some((child) => "tagName" in child);
    const text = leaf
      ? element.node.childNodes
          .map((child) => ("value" in child ? child.value : ""))
          .join("")
          .trim()
          .replace(/\s+/g, " ")
      : "";
    const quoted =
      text === "" ? "" : ` “${text.length > LABEL_TEXT ? `${text.slice(0, LABEL_TEXT)}…` : text}”`;
    elements.set(vid, {
      vid,
      tag: element.tagName,
      label: `${element.tagName}${own ? `.${own}` : ""}${quoted}`,
      parent: element.parent,
      children: element.children,
    });
  }
  return { roots: tree.roots, elements };
}

export const sameDomTree = (a: DomTree | null, b: DomTree | null): boolean => {
  if (a === null || b === null) return a === b;
  if (a.elements.size !== b.elements.size || a.roots.join() !== b.roots.join()) return false;
  for (const [vid, element] of a.elements) {
    const other = b.elements.get(vid);
    if (
      !other ||
      other.label !== element.label ||
      other.parent !== element.parent ||
      other.children.join() !== element.children.join()
    ) {
      return false;
    }
  }
  return true;
};

/** Vids of the ancestors of `vid`, nearest first. */
export function domAncestors(tree: DomTree, vid: string): string[] {
  const result: string[] = [];
  for (let at = tree.elements.get(vid)?.parent ?? null; at !== null;) {
    result.push(at);
    at = tree.elements.get(at)?.parent ?? null;
  }
  return result;
}

/**
 * The visible rows of the tree under a frame row at `depth - 1`. An element is open when `open`
 * says so, by default when it is at the top level.
 */
export function flattenDom(
  tree: DomTree,
  frameId: string,
  depth: number,
  open: (vid: string, level: number) => boolean,
): DomRow[] {
  const rows: DomRow[] = [];
  const visit = (vid: string, level: number) => {
    const element = tree.elements.get(vid);
    if (!element) return;
    const hasChildren = element.children.length > 0;
    const expanded = hasChildren && open(vid, level);
    rows.push({
      kind: "element",
      id: `${frameId}:${vid}`,
      frameId,
      vid,
      tag: element.tag,
      label: element.label,
      depth: depth + level,
      hasChildren,
      expanded,
    });
    if (expanded) for (const child of element.children) visit(child, level + 1);
  };
  for (const root of tree.roots) visit(root, 0);
  return rows;
}

/** The icon of an element row: component instance, text, control or box. */
export function domIcon(tag: string): IconName {
  if (tag.includes("-")) return "instance";
  if (TEXT_TAGS.test(tag)) return "text";
  if (CONTROL_TAGS.test(tag)) return "rect";
  return "layoutBlock";
}

/** A row of the Layers tab: a board node, or an element of the page in edit mode. */
export type TreeRow = LayerRow | DomRow;

export const rowId = (row: TreeRow): string => ("kind" in row ? row.id : row.layer.id);

/**
 * The Layers rows with the page element tree under the row of the frame in edit mode: the frame
 * row opens (unless collapsed), and an element is open when `open` (by row id) says so, by default
 * at the top level.
 */
export function withPageDom(
  rows: readonly LayerRow[],
  frameId: string | null,
  tree: DomTree | null,
  collapsed: ReadonlySet<string>,
  open: ReadonlyMap<string, boolean>,
): TreeRow[] {
  const at =
    frameId === null || tree === null ? -1 : rows.findIndex((row) => row.layer.id === frameId);
  const frame = rows[at];
  if (!frame || frameId === null || tree === null) return [...rows];
  const hasChildren = tree.roots.length > 0;
  const expanded = hasChildren && !collapsed.has(frameId);
  const result: TreeRow[] = [...rows.slice(0, at), { ...frame, hasChildren, expanded }];
  if (expanded) {
    result.push(
      ...flattenDom(
        tree,
        frameId,
        frame.depth + 1,
        (vid, level) => open.get(`${frameId}:${vid}`) ?? level < 1,
      ),
    );
  }
  result.push(...rows.slice(at + 1));
  return result;
}
