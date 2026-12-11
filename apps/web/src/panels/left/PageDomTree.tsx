import { useCallback, useContext } from "react";
import { FrameModeContext, useFrameModeState } from "../../canvas/frame/frame-mode";
import { readFramePage } from "../../canvas/frame/frame-props";
import { readNodeBox, sameBox } from "../../canvas/nodes/node-box";
import { usePageSource } from "../../collab/usePageSource";
import { useYValue } from "../../collab/useYValue";
import { Icon, Row, RowLabel } from "../../ui";
import { domIcon, readDomTree, sameDomTree, type DomRow, type DomTree } from "./page-dom-model";
import type { BoardId, NodeId, ProjectDocAccessor } from "@virta/schema";
import type { KeyboardEvent } from "react";

/** The element tree of the page whose frame is in edit mode on this board. */
export type PageDom = {
  frameId: NodeId;
  tree: DomTree;
  /** The element selected in the frame; null when none (or one without a vid). */
  selectedVid: string | null;
  /** Selects the element in the frame, as a click on it there does. */
  select: (vid: string, tag: string) => void;
};

/** An element picked from the tree has no rect until the frame's rect map places it. */
const NO_RECT = { x: 0, y: 0, width: 0, height: 0 };

/**
 * The page element tree of the board's frame in edit mode (04 · Visual editor), read from the page
 * source and kept current; null while no frame of this board is in edit mode.
 */
export function usePageDom(project: ProjectDocAccessor, boardId: BoardId): PageDom | null {
  const modes = useContext(FrameModeContext);
  const mode = useFrameModeState(modes);
  const frameId = mode.mode === "edit" ? mode.frameId : null;
  const node =
    frameId === null ? null : (project.boards.at(boardId)?.record("nodes")?.at(frameId)?.y ?? null);
  const box = useYValue(node, () => (node ? readNodeBox(node) : null), sameBox) ?? null;
  const pageId = box?.type === "frame" ? box.pageId : undefined;
  const sourceDocId =
    useYValue(project.pages.y, () => readFramePage(project, pageId)?.sourceDocId ?? null) ?? null;
  const { source } = usePageSource(sourceDocId);
  const html = source?.text("html") ?? null;
  const tree =
    useYValue(html, () => (html ? readDomTree(html.toJSON()) : null), sameDomTree) ?? null;
  const select = useCallback(
    (vid: string, tag: string) => {
      if (modes && frameId !== null) modes.selectElement(frameId, { vid, tag, rect: NO_RECT });
    },
    [modes, frameId],
  );
  if (frameId === null || tree === null) return null;
  return { frameId, tree, selectedVid: mode.element?.vid ?? null, select };
}

type RowProps = {
  row: DomRow;
  active: boolean;
  tabStop: boolean;
  position: number;
  size: number;
  onSelect: () => void;
  onToggle: () => void;
  onFocus: () => void;
  onKeyDown: (event: KeyboardEvent) => void;
};

/** A row of the page element tree (mock sidebar.js `.sb-layer--el`). */
export function PageDomRow({
  row,
  active,
  tabStop,
  position,
  size,
  onSelect,
  onToggle,
  onFocus,
  onKeyDown,
}: RowProps) {
  return (
    <Row
      role="treeitem"
      tabIndex={tabStop ? 0 : -1}
      aria-level={row.depth + 1}
      aria-selected={active}
      aria-expanded={row.hasChildren ? row.expanded : undefined}
      aria-posinset={position}
      aria-setsize={size}
      aria-label={row.label}
      data-layer-id={row.id}
      data-element-vid={row.vid}
      className="lt-row lt-el"
      style={{ paddingLeft: 8 + row.depth * 14 }}
      active={active}
      onClick={onSelect}
      onFocus={onFocus}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget) onKeyDown(event);
      }}
    >
      {row.hasChildren ? (
        <button
          type="button"
          tabIndex={-1}
          className={row.expanded ? "v-row__caret lt-caret is-open" : "v-row__caret lt-caret"}
          aria-hidden="true"
          onClick={(event) => {
            event.stopPropagation();
            onToggle();
          }}
        >
          <Icon name="chevR" size="sm" />
        </button>
      ) : (
        <span className="v-row__caret" aria-hidden="true" />
      )}
      <Icon name={domIcon(row.tag)} />
      <RowLabel>{row.label}</RowLabel>
    </Row>
  );
}
