import { BoardId } from "@virta/schema";
import {
  createBoard,
  deleteBoard,
  readBoardNodes,
  renameBoard,
  reorderBoard,
} from "@virta/schema/ops";
import { useState, type DragEvent, type KeyboardEvent } from "react";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import {
  Button,
  ContextMenu,
  Icon,
  List,
  Menu,
  Modal,
  Row,
  RowCaret,
  RowEnd,
  RowHover,
  RowLabel,
  RowMeta,
  Tooltip,
  type MenuEntry,
} from "../../ui";
import { InlineName } from "./InlineName";
import { dropPlace } from "./layers-model";
import { useLeftPanel, type LeftPanelValue } from "./left-context";
import type { BoardSummary } from "@virta/schema/ops";
import "./left.css";

const DRAG_TYPE = "application/x-virta-board";

type Drop = { id: string; place: "above" | "below" };

/** Boards of the project at the top of the sidebar (Classic) and of the navigation card (Focus). */
export function BoardsList() {
  const panel = useLeftPanel();
  if (!panel) return null;
  return <Boards panel={panel} />;
}

function nodeCount(panel: LeftPanelValue, id: string): number {
  return panel.project.boards.at(BoardId.parse(id))?.record("nodes")?.size ?? 0;
}

/** Frames of a board ("7 frames"), "Empty" without nodes, otherwise the item count. */
function BoardMeta({ panel, id }: { panel: LeftPanelValue; id: string }) {
  const t = useT("common");
  const board = panel.project.boards.at(BoardId.parse(id));
  const counts = useYValue(
    board?.y ?? null,
    () => {
      const nodes = readBoardNodes(panel.project, BoardId.parse(id));
      return {
        frames: nodes.filter((node) => node.box.type === "frame").length,
        total: nodes.length,
      };
    },
    (a, b) => a.frames === b.frames && a.total === b.total,
  );
  if (!counts) return null;
  const label =
    counts.total === 0
      ? t("left.boards.empty")
      : counts.frames > 0
        ? t("left.boards.frames", { count: counts.frames })
        : t("left.boards.items", { count: counts.total });
  return <RowMeta>{label}</RowMeta>;
}

function Boards({ panel }: { panel: LeftPanelValue }) {
  const t = useT("common");
  const { project, boards, boardId, readOnly, onBoardChange } = panel;
  const [open, setOpen] = useState(true);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<BoardSummary | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const canDelete = boards.length > 1;

  const add = () => {
    onBoardChange(createBoard(project));
  };

  const confirmDelete = () => {
    if (!deleting) return;
    const index = boards.findIndex((board) => board.id === deleting.id);
    if (deleteBoard(project, BoardId.parse(deleting.id)) && boardId === deleting.id) {
      const next = boards[index + 1] ?? boards[index - 1];
      if (next) onBoardChange(next.id);
    }
    setDeleting(null);
  };

  const moveTo = (id: string, targetId: string, place: "above" | "below") => {
    const target = boards.findIndex((board) => board.id === targetId);
    const from = boards.findIndex((board) => board.id === id);
    if (target === -1 || from === -1) return;
    const slot = place === "above" ? target : target + 1;
    reorderBoard(project, BoardId.parse(id), from < slot ? slot - 1 : slot);
  };

  const onKeyDown = (event: KeyboardEvent, board: BoardSummary, index: number) => {
    if (readOnly) return;
    if (event.key === "F2") {
      event.preventDefault();
      setRenaming(board.id);
    } else if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      event.preventDefault();
      reorderBoard(project, BoardId.parse(board.id), index + (event.key === "ArrowUp" ? -1 : 1));
    }
  };

  const onDragOver = (event: DragEvent<HTMLElement>, id: string) => {
    if (!dragging || dragging === id) return;
    event.preventDefault();
    const rect = event.currentTarget.getBoundingClientRect();
    setDrop({ id, place: dropPlace(event.clientY - rect.top, rect.height) });
  };

  return (
    <>
      <header className="sb-h">
        <button
          type="button"
          className="sb-h__toggle"
          aria-expanded={open}
          aria-label={t("left.boards.toggle")}
          onClick={() => {
            setOpen((value) => !value);
          }}
        >
          <RowCaret open={open} />
          {t("left.boards.title")}
        </button>
        <Tooltip content={t("left.boards.add")}>
          <Button
            icon
            variant="ghost"
            size="sm"
            aria-label={t("left.boards.add")}
            disabled={readOnly}
            onClick={add}
          >
            <Icon name="plus" />
          </Button>
        </Tooltip>
      </header>
      {open ? (
        <List role="group" aria-label={t("left.boards.title")}>
          {boards.map((board, index) => {
            const current = board.id === boardId;
            const entries: MenuEntry[] = [
              {
                label: t("left.boards.rename"),
                icon: "type",
                disabled: readOnly,
                onSelect: () => {
                  setRenaming(board.id);
                },
              },
              { separator: true },
              {
                label: canDelete ? t("left.boards.delete") : t("left.boards.lastBoard"),
                icon: "trash",
                danger: true,
                disabled: readOnly || !canDelete,
                onSelect: () => {
                  setDeleting(board);
                },
              },
            ];
            return (
              <ContextMenu key={board.id} items={entries} aria-label={board.name}>
                <Row
                  className={drop?.id === board.id ? `lt-drop lt-drop--${drop.place}` : undefined}
                  icon="board"
                  active={current}
                  draggable={!readOnly && renaming !== board.id}
                  onDragStart={(event) => {
                    event.dataTransfer.setData(DRAG_TYPE, board.id);
                    event.dataTransfer.effectAllowed = "move";
                    setDragging(board.id);
                  }}
                  onDragEnd={() => {
                    setDragging(null);
                    setDrop(null);
                  }}
                  onDragOver={(event) => {
                    onDragOver(event, board.id);
                  }}
                  onDragLeave={() => {
                    setDrop((value) => (value?.id === board.id ? null : value));
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    if (dragging && drop) moveTo(dragging, board.id, drop.place);
                    setDragging(null);
                    setDrop(null);
                  }}
                >
                  {renaming === board.id ? (
                    <InlineName
                      value={board.name}
                      label={t("left.boards.renameLabel")}
                      onCommit={(name) => {
                        renameBoard(project, BoardId.parse(board.id), name);
                        setRenaming(null);
                      }}
                      onCancel={() => {
                        setRenaming(null);
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      className="lt-main"
                      aria-label={board.name}
                      aria-current={current ? "true" : undefined}
                      onClick={() => {
                        onBoardChange(board.id);
                      }}
                      onDoubleClick={() => {
                        if (!readOnly) setRenaming(board.id);
                      }}
                      onKeyDown={(event) => {
                        onKeyDown(event, board, index);
                      }}
                    >
                      <RowLabel>{board.name}</RowLabel>
                      <BoardMeta panel={panel} id={board.id} />
                    </button>
                  )}
                  <RowEnd>
                    <RowHover>
                      <Menu
                        items={entries}
                        aria-label={t("left.boards.actions")}
                        trigger={
                          <Button
                            icon
                            variant="ghost"
                            size="sm"
                            aria-label={`${t("left.boards.actions")}: ${board.name}`}
                          >
                            <Icon name="more" />
                          </Button>
                        }
                      />
                    </RowHover>
                  </RowEnd>
                </Row>
              </ContextMenu>
            );
          })}
        </List>
      ) : null}
      {deleting ? (
        <Modal
          open
          size="sm"
          title={t("left.boards.deleteTitle")}
          onOpenChange={(next) => {
            if (!next) setDeleting(null);
          }}
          footer={
            <>
              <Button
                onClick={() => {
                  setDeleting(null);
                }}
              >
                {t("actions.cancel")}
              </Button>
              <Button variant="danger" onClick={confirmDelete}>
                {t("left.boards.deleteConfirm")}
              </Button>
            </>
          }
        >
          <p>
            {nodeCount(panel, deleting.id) === 0
              ? t("left.boards.deleteBodyEmpty", { name: deleting.name })
              : t("left.boards.deleteBody", {
                  name: deleting.name,
                  count: nodeCount(panel, deleting.id),
                })}
          </p>
        </Modal>
      ) : null}
    </>
  );
}
