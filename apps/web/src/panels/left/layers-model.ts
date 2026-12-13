import { NodeType, type BoardId, type NodeId, type ProjectDocAccessor } from "@virta/schema";
import { readZOrder } from "@virta/schema/ops";
import { z } from "zod";

/** A node as the layers tree needs it. */
export type Layer = {
  id: NodeId;
  type: NodeType;
  name?: string | undefined;
  locked: boolean;
  parentId?: string | undefined;
  /** Frames: the page they show, to name the layer after it. */
  pageId?: string | undefined;
  /** Frames: the snapshot and viewport shown, for the same purpose. */
  snapshotId?: string | undefined;
  viewport?: { breakpointId?: string | undefined; width: number } | undefined;
};

export type LayerRow = {
  layer: Layer;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
};

const Fields = z.object({
  type: NodeType,
  name: z.string().optional().catch(undefined),
  locked: z.boolean().catch(false),
  parentId: z.string().optional().catch(undefined),
  pageId: z.string().optional().catch(undefined),
  snapshotId: z
    .string()
    .nullish()
    .transform((value) => value ?? undefined)
    .catch(undefined),
  viewport: z
    .object({ breakpointId: z.string().optional(), width: z.number() })
    .optional()
    .catch(undefined),
});

/** Valid layers of a board in z-order (last = on top). Nodes a peer wrote badly are left out. */
export function readLayers(project: ProjectDocAccessor, boardId: BoardId): Layer[] {
  const nodes = project.boards.at(boardId)?.record("nodes");
  const layers: Layer[] = [];
  for (const id of readZOrder(project, boardId)) {
    const source = nodes?.at(id)?.y;
    if (!source) continue;
    const fields = Fields.safeParse({
      type: source.get("type"),
      name: source.get("name"),
      locked: source.get("locked"),
      parentId: source.get("parentId"),
      pageId: source.get("pageId"),
      snapshotId: source.get("snapshotId"),
      viewport: source.get("viewport"),
    });
    if (fields.success) layers.push({ id, ...fields.data });
  }
  return layers;
}

export function sameLayers(a: readonly Layer[], b: readonly Layer[]): boolean {
  return (
    a.length === b.length &&
    a.every((layer, index) => {
      const other = b[index];
      return (
        other !== undefined &&
        layer.id === other.id &&
        layer.type === other.type &&
        layer.name === other.name &&
        layer.locked === other.locked &&
        layer.parentId === other.parentId &&
        layer.pageId === other.pageId &&
        layer.snapshotId === other.snapshotId &&
        layer.viewport?.breakpointId === other.viewport?.breakpointId &&
        layer.viewport?.width === other.viewport?.width
      );
    })
  );
}

export type LayerIndex = {
  byId: ReadonlyMap<string, Layer>;
  /** Top-level layers, topmost first. */
  roots: readonly Layer[];
  /** Children of each layer, topmost first. */
  children: ReadonlyMap<string, readonly Layer[]>;
  /** Parent id of each layer that has a parent in the board. */
  parentOf: ReadonlyMap<string, string>;
};

/**
 * Groups layers by `parentId`, topmost first (the reverse of z-order, as in the mock and Figma).
 * A layer whose parent is missing, or that sits in a parent cycle written by a peer, is shown at
 * the top level instead of disappearing.
 */
export function indexLayers(layers: readonly Layer[]): LayerIndex {
  const byId = new Map<string, Layer>(layers.map((layer) => [layer.id, layer]));
  const ancestorsLoop = (layer: Layer): boolean => {
    const seen = new Set<string>([layer.id]);
    for (let parent = layer.parentId; parent !== undefined; parent = byId.get(parent)?.parentId) {
      if (!byId.has(parent)) return false;
      if (seen.has(parent)) return true;
      seen.add(parent);
    }
    return false;
  };
  const roots: Layer[] = [];
  const children = new Map<string, Layer[]>();
  const parentOf = new Map<string, string>();
  for (const layer of [...layers].reverse()) {
    const parent = layer.parentId;
    if (parent === undefined || !byId.has(parent) || ancestorsLoop(layer)) {
      roots.push(layer);
      continue;
    }
    parentOf.set(layer.id, parent);
    children.set(parent, [...(children.get(parent) ?? []), layer]);
  }
  return { byId, roots, children, parentOf };
}

/** Visible rows in tree order; layers in `collapsed` hide their children. */
export function flattenLayers(index: LayerIndex, collapsed: ReadonlySet<string>): LayerRow[] {
  const rows: LayerRow[] = [];
  const visit = (layer: Layer, depth: number) => {
    const kids = index.children.get(layer.id) ?? [];
    const expanded = kids.length > 0 && !collapsed.has(layer.id);
    rows.push({ layer, depth, hasChildren: kids.length > 0, expanded });
    if (expanded) for (const kid of kids) visit(kid, depth + 1);
  };
  for (const root of index.roots) visit(root, 0);
  return rows;
}

/** The ancestors of a layer, nearest first. */
export function ancestorsOf(index: LayerIndex, id: string): string[] {
  const result: string[] = [];
  for (
    let parent = index.parentOf.get(id);
    parent !== undefined;
    parent = index.parentOf.get(parent)
  ) {
    result.push(parent);
  }
  return result;
}

/** Rows beyond this count are windowed: only the ones in view are mounted. */
export const VIRTUALIZE_AFTER = 200;
/** Fixed row height in px (matches `.lt-row` in left.css). */
export const ROW_HEIGHT = 28;
const OVERSCAN = 8;

export type RowWindow = { start: number; end: number };

/** The slice of rows to mount for a scroll position; everything when the list is small. */
export function rowWindow(total: number, scrollTop: number, viewport: number): RowWindow {
  if (total <= VIRTUALIZE_AFTER) return { start: 0, end: total };
  const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const end = Math.min(total, Math.ceil((scrollTop + viewport) / ROW_HEIGHT) + OVERSCAN);
  return { start, end };
}

/** Drop position inside a row: the upper half puts the dragged layer in front of it. */
export function dropPlace(offsetY: number, height: number): "above" | "below" {
  return offsetY < height / 2 ? "above" : "below";
}
