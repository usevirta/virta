import { BoardId, can } from "@virta/schema";
import { MAX_NAME_LENGTH, readBoardNodes } from "@virta/schema/ops";
import {
  createPage,
  deletePage,
  duplicatePage,
  pageDeletionImpact,
  renamePage,
  type PageDeletionImpact,
} from "@virta/schema/ops";
import { Fragment, useSyncExternalStore, useMemo, useState, type KeyboardEvent } from "react";
import { useErrorMessage } from "../../app/use-error-message";
import { useYValue } from "../../collab/useYValue";
import { setPageDrag } from "../../doc/page-drag";
import { useT } from "../../i18n/hooks";
import {
  Button,
  RowCaret,
  ContextMenu,
  EmptyState,
  Icon,
  Input,
  List,
  Menu,
  Modal,
  Row,
  RowEnd,
  RowHover,
  RowLabel,
  RowMeta,
  Tooltip,
  useToast,
  type MenuEntry,
} from "../../ui";
import { InlineName } from "./InlineName";
import { useLeftPanel, type LeftPanelValue } from "./left-context";
import {
  filterPages,
  nextPageName,
  PAGE_ICON,
  readPages,
  samePages,
  type PageSummary,
} from "./pages-model";
import { PageStates, ProposalBadge } from "./PageStates";
import type { NodeId, PageId } from "@virta/schema";
import "./left.css";

const NO_PAGES: PageSummary[] = [];

type Deleting = { page: PageSummary; impact: PageDeletionImpact };

/** The Pages tab of the sidebar: the project's pages with create, rename, duplicate, delete, search. */
export function PagesList() {
  const panel = useLeftPanel();
  if (!panel) return null;
  return <Pages panel={panel} />;
}

function Pages({ panel }: { panel: LeftPanelValue }) {
  const t = useT("common");
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const { project, pageOps } = panel;
  const editable = !panel.readOnly && can(pageOps.role, "editProject");
  const pages = useYValue(project.pages.y, () => readPages(project), samePages) ?? NO_PAGES;
  const boardId = BoardId.safeParse(panel.boardId).data;
  const framesByPage = useYValue(
    boardId ? (project.boards.at(boardId)?.y ?? null) : null,
    () => {
      const found: Record<string, NodeId[]> = {};
      for (const node of boardId ? readBoardNodes(project, boardId) : []) {
        if (node.box.type === "frame" && node.box.pageId) {
          (found[node.box.pageId] ??= []).push(node.id);
        }
      }
      return found;
    },
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  const selected = useSyncExternalStore(panel.selection.subscribe, panel.selection.getSnapshot);
  const [expanded, setExpanded] = useState<ReadonlySet<PageId>>(new Set());
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<PageId | null>(null);
  const [deleting, setDeleting] = useState<Deleting | null>(null);
  const [busy, setBusy] = useState(false);
  const shown = useMemo(() => filterPages(pages, query), [pages, query]);

  const fail = (error: unknown) => {
    toast({ message: errorMessage(error), icon: "error" });
  };

  const add = () => {
    if (busy) return;
    setBusy(true);
    createPage(pageOps, { name: nextPageName(pages) })
      .then((created) => {
        setQuery("");
        setRenaming(created.id);
      })
      .catch(fail)
      .finally(() => {
        setBusy(false);
      });
  };

  const duplicate = (source: PageSummary) => {
    if (busy) return;
    setBusy(true);
    const name = t("left.pages.copyName", { name: source.name }).slice(0, MAX_NAME_LENGTH);
    duplicatePage(pageOps, source.id, name)
      .catch(fail)
      .finally(() => {
        setBusy(false);
      });
  };

  const askDelete = (page: PageSummary) => {
    setDeleting({ page, impact: pageDeletionImpact(project, page.id) });
  };

  const confirmDelete = () => {
    if (!deleting) return;
    try {
      deletePage(pageOps, deleting.page.id);
    } catch (error) {
      fail(error);
    }
    setDeleting(null);
  };

  const onKeyDown = (event: KeyboardEvent, page: PageSummary) => {
    if (!editable) return;
    if (event.key === "F2") {
      event.preventDefault();
      setRenaming(page.id);
    }
  };

  const frameLabel = (boardId: string, name: string | undefined) => {
    const board = project.boards.at(boardId as Parameters<typeof project.boards.at>[0]);
    const boardName = board?.get("name");
    const label = name ?? t("canvas.frame.untitled");
    return typeof boardName === "string" ? `${boardName} · ${label}` : label;
  };

  return (
    <>
      <header className="sb-h">
        <span>{t("left.pages.title")}</span>
        <Tooltip content={t("left.pages.add")}>
          <Button
            icon
            variant="ghost"
            size="sm"
            aria-label={t("left.pages.add")}
            disabled={!editable || busy}
            onClick={add}
          >
            <Icon name="plus" />
          </Button>
        </Tooltip>
      </header>
      <div className="pg-search">
        <Input
          size="sm"
          type="search"
          aria-label={t("left.pages.search")}
          placeholder={t("left.pages.search")}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
      </div>
      {shown.length === 0 ? (
        <EmptyState
          icon={pages.length === 0 ? "page" : "search"}
          title={pages.length === 0 ? t("left.pages.empty.title") : t("left.pages.noMatch.title")}
          className="shell-tab-empty"
        >
          {pages.length === 0 ? t("left.pages.empty.body") : t("left.pages.noMatch.body")}
        </EmptyState>
      ) : (
        <List role="group" className="pg-list" aria-label={t("left.pages.title")}>
          {shown.map((page) => {
            const open = expanded.has(page.id);
            const frames = framesByPage?.[page.id] ?? [];
            const frameCount = frames.length;
            const frameId = frames[0];
            const entries: MenuEntry[] = [
              ...(frameId && panel.recordFrame
                ? [
                    {
                      label: t("recorder.record"),
                      icon: "record",
                      disabled: !editable,
                      onSelect: () => panel.recordFrame?.(frameId),
                    } satisfies MenuEntry,
                  ]
                : []),
              {
                label: t("left.pages.rename"),
                icon: "type",
                disabled: !editable,
                onSelect: () => {
                  setRenaming(page.id);
                },
              },
              {
                label: t("left.pages.duplicate"),
                icon: "duplicate",
                disabled: !editable || busy,
                onSelect: () => {
                  duplicate(page);
                },
              },
              { separator: true },
              {
                label: t("left.pages.delete"),
                icon: "trash",
                danger: true,
                disabled: !editable,
                onSelect: () => {
                  askDelete(page);
                },
              },
            ];
            return (
              <Fragment key={page.id}>
                <ContextMenu items={entries} aria-label={page.name}>
                  <Row
                    active={selected.length === 1 && frames.some((id) => selected.includes(id))}
                    draggable={renaming !== page.id}
                    data-kind={page.kind}
                    onDragStart={(event) => {
                      setPageDrag(event.dataTransfer, {
                        pageId: page.id,
                        projectId: pageOps.projectId,
                      });
                      event.dataTransfer.effectAllowed = "copy";
                    }}
                  >
                    <button
                      type="button"
                      className="pg-caret"
                      aria-expanded={open}
                      aria-label={t("inspector.expand", { name: page.name })}
                      onClick={() => {
                        const next = new Set(expanded);
                        if (open) next.delete(page.id);
                        else next.add(page.id);
                        setExpanded(next);
                      }}
                    >
                      <RowCaret open={open} />
                    </button>
                    <Icon name={PAGE_ICON[page.kind]} />
                    {renaming === page.id ? (
                      <InlineName
                        value={page.name}
                        label={t("left.pages.renameLabel")}
                        onCommit={(name) => {
                          try {
                            renamePage(pageOps, page.id, name);
                          } catch (error) {
                            fail(error);
                          }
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
                        aria-label={`${t(`left.pages.kind.${page.kind}`)}: ${page.name}`}
                        onDoubleClick={() => {
                          if (editable) setRenaming(page.id);
                        }}
                        onKeyDown={(event) => {
                          onKeyDown(event, page);
                        }}
                      >
                        <RowLabel>{page.name}</RowLabel>
                        <ProposalBadge project={project} pageId={page.id} />
                        <RowMeta>{frameCount}</RowMeta>
                      </button>
                    )}
                    <RowEnd>
                      <RowHover>
                        <Menu
                          items={entries}
                          aria-label={t("left.pages.actions")}
                          trigger={
                            <Button
                              icon
                              variant="ghost"
                              size="sm"
                              aria-label={`${t("left.pages.actions")}: ${page.name}`}
                            >
                              <Icon name="more" />
                            </Button>
                          }
                        />
                      </RowHover>
                    </RowEnd>
                  </Row>
                </ContextMenu>
                {open && (
                  <PageStates
                    panel={panel}
                    pageId={page.id}
                    frames={frames}
                    editable={editable}
                    selected={selected}
                  />
                )}
              </Fragment>
            );
          })}
        </List>
      )}
      {deleting ? (
        <Modal
          open
          size="sm"
          title={t("left.pages.deleteTitle")}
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
                {t("left.pages.deleteConfirm")}
              </Button>
            </>
          }
        >
          <p>
            {deleting.impact.frames.length === 0
              ? t("left.pages.deleteBodyEmpty", { name: deleting.page.name })
              : t("left.pages.deleteBody", {
                  name: deleting.page.name,
                  count: deleting.impact.frames.length,
                })}
          </p>
          {deleting.impact.frames.length > 0 ? (
            <ul className="pg-impact" aria-label={t("left.pages.deleteFrames")}>
              {deleting.impact.frames.map((frame) => (
                <li key={frame.nodeId}>{frameLabel(frame.boardId, frame.name)}</li>
              ))}
            </ul>
          ) : null}
        </Modal>
      ) : null}
    </>
  );
}
