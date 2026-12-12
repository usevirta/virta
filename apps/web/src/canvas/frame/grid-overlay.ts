import { transact } from "@virta/schema";
import { readFrameNode, setFrameGridOverlay } from "@virta/schema/ops";
import { indexVariables, readTokenSet, resolveValue, type ModeSelection } from "@virta/tokens";
import type { Shortcut } from "../../shortcuts/registry";
import type {
  BoardId,
  GridStyle,
  NodeId,
  ProjectDocAccessor,
  StyleId,
  TokenSet,
} from "@virta/schema";

/** A grid style with its bound values resolved: lengths in CSS pixels. */
export type GridGeometry = {
  columns: number;
  gutter: number;
  margin: number;
  maxWidth?: number;
};

/** One column of the overlay: its left edge and width, in frame document pixels. */
export type GridColumn = { x: number; width: number };

const finite = (value: number) => (Number.isFinite(value) ? value : 0);

/**
 * The columns a grid style lays out across a frame `width` wide, as its `.grid-<name>` class does
 * (08 · Grid style, `gridStyleCss`): a border box at most `maxWidth` wide and centered, but never
 * narrower than its two `margin`s (`padding-inline`); `columns` equal tracks (`minmax(0, 1fr)`)
 * `gutter` apart (`column-gap`). Gutters wider than the content leave zero-wide columns that run
 * past the box, as the CSS overflows.
 */
export function gridColumns(width: number, geometry: GridGeometry): GridColumn[] {
  const columns = Math.max(0, Math.floor(finite(geometry.columns)));
  if (columns === 0) return [];
  const frame = Math.max(0, finite(width));
  const margin = Math.max(0, finite(geometry.margin));
  const capped =
    geometry.maxWidth === undefined ? frame : Math.min(frame, Math.max(0, geometry.maxWidth));
  const box = Math.max(capped, 2 * margin);
  // `margin-inline: auto` centers a box narrower than the frame; a wider one starts at the left.
  const offset = geometry.maxWidth === undefined ? 0 : Math.max(0, (frame - box) / 2);
  const content = box - 2 * margin;
  const gutter = Math.max(0, finite(geometry.gutter));
  const column = Math.max(0, (content - gutter * (columns - 1)) / columns);
  return Array.from({ length: columns }, (_, index) => ({
    x: offset + margin + index * (column + gutter),
    width: column,
  }));
}

/**
 * The geometry of a grid style of the token set, its bound gutter and margin resolved in `modes`
 * (the frame's own over the board preview); null when the style is missing or a bound value does
 * not resolve to a number.
 */
export function resolveGridGeometry(
  tokens: TokenSet,
  styleId: StyleId,
  modes: ModeSelection,
): GridGeometry | null {
  const style: GridStyle | undefined = tokens.gridStyles[styleId];
  if (!style) return null;
  let index: ReturnType<typeof indexVariables> | null = null;
  const length = (value: GridStyle["gutter"]): number | null => {
    if (typeof value === "number") return value;
    index ??= indexVariables(tokens);
    const resolved = resolveValue(index, value.var, modes);
    return typeof resolved === "number" ? resolved : null;
  };
  const gutter = length(style.gutter);
  const margin = length(style.margin);
  if (gutter === null || margin === null) return null;
  return {
    columns: style.columns,
    gutter,
    margin,
    ...(style.maxWidth === undefined ? {} : { maxWidth: style.maxWidth }),
  };
}

/** Grid styles of the token set by name, for the choice and the shortcut's default. */
export function sortedGridStyles(tokens: TokenSet): GridStyle[] {
  return Object.values(tokens.gridStyles).sort(
    (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
}

/** Shows or hides the layout grid of the selected frames (`view.gridOverlay`). */
export const GRID_OVERLAY_SHORTCUT = "shift+g";

/**
 * The shortcut's toggle over the frames among `ids`: when any shows a grid, all hide it;
 * otherwise all show the first grid style by name. False when nothing changes (no frame among
 * the ids, or no grid style to show).
 */
export function toggleGridOverlays(
  project: ProjectDocAccessor,
  boardId: BoardId,
  ids: readonly NodeId[],
  tokens: TokenSet,
): boolean {
  const frames = ids.flatMap((id) => {
    const frame = readFrameNode(project, boardId, id);
    return frame ? [{ id, shown: (frame.gridOverlay ?? null) !== null }] : [];
  });
  if (frames.length === 0) return false;
  const hide = frames.some((frame) => frame.shown);
  const first = sortedGridStyles(tokens)[0]?.id ?? null;
  if (!hide && first === null) return false;
  transact(project.doc, "user", () => {
    for (const frame of frames)
      setFrameGridOverlay(project, boardId, frame.id, hide ? null : first);
  });
  return true;
}

/**
 * `view.gridOverlay` for the board's selection (`toggleGridOverlays`), idle until a frame is
 * selected by someone who may edit the board.
 */
export function gridOverlayShortcut(
  project: ProjectDocAccessor,
  boardId: BoardId,
  selected: readonly NodeId[],
  canEdit: () => boolean,
): Shortcut {
  return {
    id: "view.gridOverlay",
    combo: GRID_OVERLAY_SHORTCUT,
    group: "view",
    labelKey: "view.gridOverlay",
    order: 30,
    when: () => canEdit() && selected.some((id) => readFrameNode(project, boardId, id) !== null),
    run: () => {
      toggleGridOverlays(project, boardId, selected, readTokenSet(project).tokens);
    },
  };
}
