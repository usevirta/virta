import { createContext, useContext, useState } from "react";
import { useApi } from "../../app/api-context";
import { initialsOf } from "../../app/layout/initials";
import { useErrorMessage } from "../../app/use-error-message";
import { useYValue } from "../../collab/useYValue";
import { useT, useFormat } from "../../i18n/hooks";
import { definePanel, type PanelProps } from "../../shell/panels/registry";
import { Button, Avatar, Badge, Icon, Select, Segmented } from "../../ui";
import { deserialize, plain } from "./body";
import { ThreadPopover } from "./ThreadPopover";
import type { ThreadSummary, useCommentMode } from "./CommentMode";
import type { ProjectEventSource } from "../../canvas/frame/asset-alias-events";
import type { ProjectDocAccessor, PageId } from "@virta/schema";
import "./panel.css";

type Scope = {
  project: ProjectDocAccessor;
  mode: ReturnType<typeof useCommentMode>;
  writable: boolean;
  self: string;
  events: ProjectEventSource | null;
  jump: (thread: ThreadSummary) => void;
};
export const CommentsContext = createContext<Scope | null>(null);
const BOARD_ONLY = "board";
const filters = ["open", "unread", "involvingMe", "mentions", "resolved"] as const;
type Filter = (typeof filters)[number];
function matches(thread: ThreadSummary, kind: Filter) {
  if (kind === "resolved") return thread.status === "resolved";
  return (
    thread.status === "open" &&
    (kind === "open" ||
      (kind === "involvingMe"
        ? thread.participated
        : kind === "mentions"
          ? thread.mentioned
          : thread.unread))
  );
}
function locations(project: ProjectDocAccessor, threads: ThreadSummary[]) {
  return threads.map(({ anchor: a }) => {
    const board = project.boards.at(a.boardId);
    const id = a.kind === "node" ? a.nodeId : a.kind === "board" ? undefined : a.frameId;
    const node = id ? board?.record("nodes")?.at(id) : undefined;
    const page = node?.y.get("pageId");
    return {
      board: board?.get("name"),
      lost: !board || (!!id && !node),
      page: typeof page === "string" ? page : "",
    };
  });
}
export function CommentsPanel({ close }: PanelProps) {
  const scope = useContext(CommentsContext);
  return scope ? <ThreadList {...scope} close={close} /> : null;
}
export function ThreadList({
  project,
  mode,
  writable,
  self,
  events,
  jump,
  close,
}: Scope & { close: () => void }) {
  const t = useT(),
    fmt = useFormat(),
    api = useApi(),
    message = useErrorMessage();
  const labels = {
    open: t("commentsPanel.open"),
    unread: t("commentsPanel.unread"),
    involvingMe: t("commentsPanel.involvingMe"),
    mentions: t("commentsPanel.mentions"),
    resolved: t("commentsPanel.resolved"),
  };
  const [filter, setFilter] = useState<Filter>("open");
  const [board, setBoard] = useState(""),
    [page, setPage] = useState("");
  const [sort, setSort] = useState<"new" | "old">("new");
  const [detail, setDetail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const { threads, path, reload } = mode;
  const targets =
    useYValue(
      project.boards.y,
      () => locations(project, threads),
      (a, b) =>
        a.length === b.length &&
        a.every(
          (v, i) => v.board === b[i]?.board && v.page === b[i]?.page && v.lost === b[i]?.lost,
        ),
    ) ?? [];
  const pages =
    useYValue(
      project.pages.y,
      () =>
        new Map(
          [...new Set(targets.map((v) => v.page))].map((id) => [
            id,
            project.pages.at(id as PageId)?.get("name") ?? id,
          ]),
        ),
      (a, b) => a.size === b.size && [...a].every(([id, name]) => b.get(id) === name),
    ) ?? new Map<string, string>();
  const rows = threads.flatMap((thread, i) => {
    const target = targets[i];
    if (!target) return [];
    const date = thread.latest?.at ?? thread.createdAt;
    return [{ thread, ...target, date: date ? Date.parse(date) : 0 }];
  });
  const boards = new Map(
    rows.map((r) => [r.thread.anchor.boardId, r.board ?? t("commentsPanel.deletedBoard")]),
  );
  const base = rows.filter(
    (r) =>
      (!board || r.thread.anchor.boardId === board) && (!page || (r.page || BOARD_ONLY) === page),
  );
  const shown = base
    .filter((r) => matches(r.thread, filter))
    .sort((a, b) => (sort === "new" ? b.date - a.date : a.date - b.date));
  const selected = threads.find((r) => r.id === detail);
  function open(r: ThreadSummary, lost: boolean) {
    if (lost) setDetail(r.id);
    else {
      close();
      jump(r);
    }
  }
  async function toggle(thread: ThreadSummary) {
    setBusy(true);
    setError(null);
    try {
      await api.send("PATCH", path + "/" + thread.id, {
        status: thread.status === "resolved" ? "open" : "resolved",
      });
      reload();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  if (selected)
    return (
      <ThreadPopover
        key={detail}
        anchor={selected.anchor}
        thread={selected}
        missing
        close={() => setDetail("")}
        created={reload}
        self={self}
        writable={writable}
        path={path}
        events={events}
        refresh={reload}
      />
    );
  return (
    <div className="cm-list">
      <div className="cm-controls cm-filters">
        {filters.map((k) => (
          <Button
            key={k}
            variant="ghost"
            size="sm"
            className="cm-pill"
            active={filter === k}
            onClick={() => setFilter(k)}
          >
            {labels[k]} <b>{base.filter((r) => matches(r.thread, k)).length}</b>
          </Button>
        ))}
      </div>
      <div className="cm-controls">
        <Select
          size="sm"
          aria-label={t("thread.board")}
          value={board}
          onChange={(e) => setBoard(e.currentTarget.value)}
        >
          <option value="">{t("commentsPanel.boards")}</option>
          {[...boards].map(([id, name]) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </Select>
        <Select
          size="sm"
          aria-label={t("commentsPanel.page")}
          value={page}
          onChange={(e) => setPage(e.currentTarget.value)}
        >
          <option value="">{t("commentsPanel.pages")}</option>
          <option value={BOARD_ONLY}>{t("thread.board")}</option>
          {[...pages]
            .filter(([id]) => id)
            .map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
        </Select>
        <Segmented
          aria-label={t("commentsPanel.sort")}
          value={sort}
          onValueChange={setSort}
          options={[
            { value: "new", label: t("commentsPanel.new") },
            { value: "old", label: t("commentsPanel.old") },
          ]}
        />
      </div>
      {error || mode.error ? (
        <Button
          onClick={() => {
            setError(null);
            reload();
          }}
        >
          {message(error ?? mode.error)}
        </Button>
      ) : !shown.length ? (
        <p role="status" className="v-muted">
          {t("commentsPanel.empty")}
        </p>
      ) : null}
      {shown.map(({ thread: r, lost, board, page, date }) => {
        const latest = r.latest;
        const action = r.status === "open" ? t("thread.resolve") : t("thread.reopen");
        return (
          <div className="cm-entry" key={r.id}>
            <Button variant="ghost" className="cm-jump" onClick={() => open(r, lost)}>
              <Avatar
                name={r.creatorName}
                initials={initialsOf(r.creatorName, "")}
                agent={r.authorKind === "agent"}
              />
              <span className="cm-summary">
                <span className="cm-head-line">
                  {r.number && <b className="cm-number">#{r.number}</b>}
                  {r.unread && (
                    <span
                      className="cm-unread"
                      role="img"
                      aria-label={t("pins.unread")}
                      title={t("pins.unread")}
                    />
                  )}
                  <span className="v-muted cm-where">
                    {[
                      pages.get(page) || t("thread.board"),
                      board ?? t("commentsPanel.deletedBoard"),
                    ].join(" · ")}
                  </span>
                  {r.authorKind === "agent" && <Badge tone="agent">{t("thread.agent")}</Badge>}
                  {lost && <Badge tone="warning">{t("pins.missing")}</Badge>}
                  {r.status === "resolved" && <Badge tone="success">{t("thread.resolved")}</Badge>}
                </span>
                <span className="cm-excerpt">
                  {latest
                    ? plain(
                        deserialize(
                          latest.body,
                          (id) => latest.names?.[id] ?? t("thread.unknown"),
                          t("thread.image"),
                        ),
                      )
                    : t("thread.deleted")}
                </span>
                <span className="v-micro">
                  {[
                    latest?.name ?? r.creatorName,
                    date
                      ? fmt.date(new Date(date), { dateStyle: "short", timeStyle: "short" })
                      : "",
                  ].join(" · ")}{" "}
                  <span className="cm-replies">
                    <Icon name="comment" size="sm" /> {r.count}
                  </span>
                </span>
              </span>
            </Button>
            <div className="cm-act">
              {!lost && (
                <Button
                  size="sm"
                  icon
                  variant="ghost"
                  aria-label={t("commentsPanel.jump")}
                  tip={t("commentsPanel.jump")}
                  onClick={() => open(r, lost)}
                >
                  <Icon name="pin" />
                </Button>
              )}
              {writable && (
                <Button
                  size="sm"
                  icon
                  variant="ghost"
                  aria-label={action}
                  tip={action}
                  disabled={busy}
                  onClick={() => void toggle(r)}
                >
                  <Icon name="checkCircle" />
                </Button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
definePanel({
  id: "comments.panel",
  titleKey: "thread.title",
  placement: "drawer",
  size: "lg",
  icon: "comment",
  component: CommentsPanel,
});
