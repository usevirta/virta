import { BoardId, NodeId, type NodeType } from "@virta/schema";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import { useYValue } from "../../collab/useYValue";
import { moveLayer, renameNode, setNodeLocked } from "../../doc/board-ops";
import { useT } from "../../i18n/hooks";
import { Button, EmptyState, Icon, Row, RowEnd, RowLabel, Tooltip, type IconName } from "../../ui";
import { InlineName } from "./InlineName";
import {
  ancestorsOf,
  dropPlace,
  flattenLayers,
  indexLayers,
  readLayers,
  ROW_HEIGHT,
  rowWindow,
  sameLayers,
  type Layer,
  type LayerRow,
} from "./layers-model";
import { useLeftPanel } from "./left-context";
import "./left.css";

const NO_LAYERS: Layer[] = [];
const DRAG_TYPE = "application/x-virta-layer";

const TYPE_ICON: Record<NodeType, IconName> = {
  frame: "frame",
  section: "section",
  group: "layers",
  sticky: "sticky",
  text: "text",
  shape: "rect",
  connector: "connector",
  freehand: "scribble",
  image: "image",
};

type Drop = { id: string; place: "above" | "below" };

/** The Layers tab of the sidebar: the active board's nodes as a tree. */
export function LayersTree() {
  const panel = useLeftPanel();
  if (!panel?.boardId) return <Empty />;
  return <Tree key={panel.boardId} panel={panel} boardId={BoardId.parse(panel.boardId)} />;
}

function Empty() {
  const t = useT("common");
  return (
    <EmptyState icon="layers" title={t("left.layers.empty.title")} className="shell-tab-empty">
      {t("left.layers.empty.body")}
    </EmptyState>
  );
}

function Tree({
  panel,
  boardId,
}: {
  panel: NonNullable<ReturnType<typeof useLeftPanel>>;
  boardId: BoardId;
}) {
  const t = useT("common");
  const { project, selection, readOnly } = panel;
  const board = project.boards.at(boardId);
  const layers =
    useYValue(board?.y ?? null, () => readLayers(project, boardId), sameLayers) ?? NO_LAYERS;
  const index = useMemo(() => indexLayers(layers), [layers]);
  const selected = useSyncExternalStore(selection.subscribe, selection.getSnapshot);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const [scroll, setScroll] = useState({ top: 0, height: 0 });
  const scroller = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<string | null>(null);

  const rows = useMemo(() => flattenLayers(index, collapsed), [index, collapsed]);
  const span = rowWindow(rows.length, scroll.top, scroll.height);
  const visible = rows.slice(span.start, span.end);
  const virtual = rows.length > span.end - span.start;

  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const measure = () => {
      setScroll({ top: element.scrollTop, height: element.clientHeight });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);

  /** Scrolls so that row `at` is fully inside the viewport. */
  const reveal = useCallback((at: number) => {
    const element = scroller.current;
    if (!element) return;
    const top = at * ROW_HEIGHT;
    if (top < element.scrollTop) element.scrollTop = top;
    else if (top + ROW_HEIGHT > element.scrollTop + element.clientHeight) {
      element.scrollTop = top + ROW_HEIGHT - element.clientHeight;
    }
    setScroll({ top: element.scrollTop, height: element.clientHeight });
  }, []);

  // A node picked on the canvas opens its ancestors and scrolls into view. Only a change of the
  // selected node does this: edits that change the rows must not move the list under the user.
  const pendingReveal = useRef<string | null>(null);
  const latest = useRef({ index, collapsed });
  useLayoutEffect(() => {
    latest.current = { index, collapsed };
  });
  const lastSelected = selected[selected.length - 1];
  useEffect(() => {
    if (lastSelected === undefined) return;
    const current = latest.current;
    const hidden = ancestorsOf(current.index, lastSelected).filter((id) =>
      current.collapsed.has(id),
    );
    pendingReveal.current = lastSelected;
    if (hidden.length > 0) {
      setCollapsed((open) => new Set([...open].filter((id) => !hidden.includes(id))));
    }
  }, [lastSelected]);

  useLayoutEffect(() => {
    const id = pendingReveal.current;
    if (id === null) return;
    const at = rows.findIndex((row) => row.layer.id === id);
    if (at === -1) return;
    pendingReveal.current = null;
    reveal(at);
  });

  useLayoutEffect(() => {
    const id = pendingFocus.current;
    if (id === null) return;
    const element = scroller.current?.querySelector<HTMLElement>(
      `[data-layer-id="${CSS.escape(id)}"]`,
    );
    if (!element) return;
    pendingFocus.current = null;
    element.focus();
  });

  const focusRow = (at: number) => {
    const row = rows[Math.min(Math.max(at, 0), rows.length - 1)];
    if (!row) return;
    reveal(rows.indexOf(row));
    pendingFocus.current = row.layer.id;
    setFocusId(row.layer.id);
  };

  if (layers.length === 0) return <Empty />;

  const tabStop =
    rows.find((row) => row.layer.id === focusId)?.layer.id ??
    rows.find((row) => selected.includes(row.layer.id))?.layer.id ??
    rows[0]?.layer.id;

  const label = (layer: Layer): string => {
    if (layer.name !== undefined && layer.name !== "") return layer.name;
    return typeName(layer.type);
  };
  const typeName = (type: NodeType): string => {
    switch (type) {
      case "frame":
        return t("left.layers.type.frame");
      case "section":
        return t("left.layers.type.section");
      case "group":
        return t("left.layers.type.group");
      case "sticky":
        return t("left.layers.type.sticky");
      case "text":
        return t("left.layers.type.text");
      case "shape":
        return t("left.layers.type.shape");
      case "connector":
        return t("left.layers.type.connector");
      case "freehand":
        return t("left.layers.type.freehand");
      case "image":
        return t("left.layers.type.image");
    }
  };

  const toggleCollapsed = (id: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  const select = (id: string, additive: boolean) => {
    const nodeId = NodeId.parse(id);
    if (additive) selection.toggle(nodeId);
    else selection.set([nodeId]);
  };

  const onKeyDown = (event: KeyboardEvent, row: LayerRow, at: number) => {
    const { layer } = row;
    const mod = event.metaKey || event.ctrlKey;
    if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      if (readOnly) return;
      const sibling = siblingOf(layer, event.key === "ArrowUp" ? "up" : "down");
      if (sibling) {
        moveLayer(
          project,
          boardId,
          layer.id,
          NodeId.parse(sibling.id),
          event.key === "ArrowUp" ? "above" : "below",
        );
        pendingFocus.current = layer.id;
      }
      return;
    }
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        focusRow(at + 1);
        break;
      case "ArrowUp":
        event.preventDefault();
        focusRow(at - 1);
        break;
      case "Home":
        event.preventDefault();
        focusRow(0);
        break;
      case "End":
        event.preventDefault();
        focusRow(rows.length - 1);
        break;
      case "ArrowRight":
        event.preventDefault();
        if (row.hasChildren && !row.expanded) toggleCollapsed(layer.id);
        else if (row.expanded) focusRow(at + 1);
        break;
      case "ArrowLeft": {
        event.preventDefault();
        if (row.expanded) toggleCollapsed(layer.id);
        else {
          const parent = index.parentOf.get(layer.id);
          const parentAt = rows.findIndex((candidate) => candidate.layer.id === parent);
          if (parentAt !== -1) focusRow(parentAt);
        }
        break;
      }
      case "Enter":
      case "F2":
        event.preventDefault();
        if (!readOnly) setRenaming(layer.id);
        break;
      case " ":
        event.preventDefault();
        select(layer.id, mod || event.shiftKey);
        break;
      case "l":
      case "L":
        if (mod && event.shiftKey) {
          event.preventDefault();
          if (!readOnly) setNodeLocked(project, boardId, layer.id, !layer.locked);
        }
        break;
    }
  };

  function siblingOf(layer: Layer, direction: "up" | "down"): Layer | undefined {
    const parent = index.parentOf.get(layer.id);
    const siblings = parent === undefined ? index.roots : (index.children.get(parent) ?? []);
    const at = siblings.findIndex((candidate) => candidate.id === layer.id);
    return siblings[direction === "up" ? at - 1 : at + 1];
  }

  const canDrop = (id: string) =>
    dragging !== null && dragging !== id && index.parentOf.get(dragging) === index.parentOf.get(id);

  const onDragOver = (event: DragEvent<HTMLElement>, id: string) => {
    if (!canDrop(id)) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    setDrop({ id, place: dropPlace(event.clientY - rect.top, rect.height) });
  };

  const onClickRow = (event: MouseEvent, layer: Layer) => {
    select(layer.id, event.shiftKey || event.metaKey || event.ctrlKey);
  };

  return (
    <div
      ref={scroller}
      className="lt"
      role="tree"
      aria-label={t("left.layers.tree")}
      aria-multiselectable="true"
      onScroll={(event) => {
        const element = event.currentTarget;
        setScroll({ top: element.scrollTop, height: element.clientHeight });
      }}
    >
      <div className="lt-spacer" style={virtual ? { height: rows.length * ROW_HEIGHT } : undefined}>
        <div
          className="lt-window"
          style={virtual ? { transform: `translateY(${span.start * ROW_HEIGHT}px)` } : undefined}
        >
          {visible.map((row, offset) => {
            const { layer } = row;
            const at = span.start + offset;
            const isSelected = selected.includes(layer.id);
            const name = label(layer);
            return (
              <Row
                key={layer.id}
                role="treeitem"
                tabIndex={layer.id === tabStop ? 0 : -1}
                aria-level={row.depth + 1}
                aria-selected={isSelected}
                aria-expanded={row.hasChildren ? row.expanded : undefined}
                aria-posinset={at + 1}
                aria-setsize={rows.length}
                aria-label={name}
                data-layer-id={layer.id}
                className={
                  drop?.id === layer.id ? `lt-row lt-drop lt-drop--${drop.place}` : "lt-row"
                }
                style={{ paddingLeft: 8 + row.depth * 14 }}
                active={isSelected}
                draggable={!readOnly && renaming !== layer.id}
                onClick={(event) => {
                  onClickRow(event, layer);
                }}
                onDoubleClick={() => {
                  if (!readOnly) setRenaming(layer.id);
                }}
                onFocus={() => {
                  setFocusId(layer.id);
                }}
                onKeyDown={(event) => {
                  if (event.target === event.currentTarget) onKeyDown(event, row, at);
                }}
                onDragStart={(event) => {
                  event.dataTransfer.setData(DRAG_TYPE, layer.id);
                  event.dataTransfer.effectAllowed = "move";
                  setDragging(layer.id);
                }}
                onDragEnd={() => {
                  setDragging(null);
                  setDrop(null);
                }}
                onDragOver={(event) => {
                  onDragOver(event, layer.id);
                }}
                onDragLeave={() => {
                  setDrop((value) => (value?.id === layer.id ? null : value));
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  if (dragging && drop && canDrop(layer.id)) {
                    moveLayer(project, boardId, NodeId.parse(dragging), layer.id, drop.place);
                  }
                  setDragging(null);
                  setDrop(null);
                }}
              >
                {row.hasChildren ? (
                  <button
                    type="button"
                    tabIndex={-1}
                    className={
                      row.expanded ? "v-row__caret lt-caret is-open" : "v-row__caret lt-caret"
                    }
                    aria-hidden="true"
                    onClick={(event) => {
                      event.stopPropagation();
                      toggleCollapsed(layer.id);
                    }}
                    onDoubleClick={(event) => {
                      event.stopPropagation();
                    }}
                  >
                    <Icon name="chevR" size="sm" />
                  </button>
                ) : (
                  <span className="v-row__caret" aria-hidden="true" />
                )}
                <Icon name={TYPE_ICON[layer.type]} />
                {renaming === layer.id ? (
                  <InlineName
                    value={layer.name ?? ""}
                    label={t("left.layers.renameLabel")}
                    onCommit={(next) => {
                      renameNode(project, boardId, layer.id, next);
                      setRenaming(null);
                      pendingFocus.current = layer.id;
                    }}
                    onCancel={() => {
                      setRenaming(null);
                      pendingFocus.current = layer.id;
                    }}
                  />
                ) : (
                  <RowLabel>{name}</RowLabel>
                )}
                <RowEnd>
                  <Tooltip content={layer.locked ? t("left.layers.unlock") : t("left.layers.lock")}>
                    <Button
                      icon
                      variant="ghost"
                      size="sm"
                      tabIndex={-1}
                      className={layer.locked ? "lt-lock is-on" : "lt-lock"}
                      aria-label={layer.locked ? t("left.layers.unlock") : t("left.layers.lock")}
                      aria-pressed={layer.locked}
                      disabled={readOnly}
                      onClick={(event) => {
                        event.stopPropagation();
                        setNodeLocked(project, boardId, layer.id, !layer.locked);
                      }}
                      onDoubleClick={(event) => {
                        event.stopPropagation();
                      }}
                    >
                      <Icon name={layer.locked ? "lock" : "unlock"} />
                    </Button>
                  </Tooltip>
                </RowEnd>
              </Row>
            );
          })}
        </div>
      </div>
    </div>
  );
}
