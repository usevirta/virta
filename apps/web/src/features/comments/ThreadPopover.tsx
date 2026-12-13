import { CommentBody } from "@virta/schema";
import { useContext, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useFormat, useT } from "../../i18n/hooks";
import { Avatar, Badge, Button, Icon, Menu, Modal } from "../../ui";
import { AuthContext } from "../auth/auth-context";
import { CommentComposer } from "./CommentComposer";
import { CommentContent } from "./CommentContent";
import { Reactions } from "./Reactions";
import type { PinDetail } from "./CommentPins";
import type { ProjectEventSource } from "../../canvas/frame/asset-alias-events";
import "./thread.css";

const People = z.array(z.object({ id: z.uuid(), name: z.string() }));
const Message = z.object({
  id: z.uuid(),
  authorId: z.uuid(),
  guest: z.boolean().optional(),
  authorKind: z.enum(["user", "agent"]),
  body: CommentBody.nullable(),
  createdAt: z.iso.datetime(),
  editedAt: z.iso.datetime().nullable(),
  reactions: z.array(z.object({ userId: z.uuid(), emoji: z.emoji() })),
});
const Detail = z.object({ comments: z.array(Message), people: People });
const Created = z.object({ id: z.uuid() });
type Props = PinDetail & {
  self: string;
  writable: boolean;
  path: string;
  events: ProjectEventSource | null;
  refresh: () => void;
};
export function ThreadPopover({
  anchor,
  thread,
  missing,
  close,
  created,
  self,
  writable,
  path,
  events,
  refresh,
}: Props) {
  const api = useApi();
  const auth = useContext(AuthContext)?.state;
  const user = auth?.status === "authenticated" && auth.user.id === self ? auth.user : null;
  const t = useT(),
    fmt = useFormat(),
    errorMessage = useErrorMessage();
  const route = thread ? path + "/" + thread.id : null;
  const { resource, reload } = useApiResource(route, Detail);
  const { resource: directory } = useApiResource(writable ? path + "/people" : null, People);
  const [editing, setEditing] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const messages = useRef<HTMLDivElement>(null);
  const data = resource.status === "ready" ? resource.data : null;
  const last = data?.comments.at(-1)?.id;
  const id = thread?.id;
  const resolved = thread?.status === "resolved";
  useEffect(
    () =>
      events?.((event) => {
        if (event.type === "resync" || (event.type === "thread" && event.threadId === id)) reload();
      }),
    [events, id, reload],
  );
  useEffect(() => {
    if (!route || !last) return;
    const box = messages.current;
    if (box) box.scrollTop = box.scrollHeight;
    void api.send("PUT", route + "/read").then(refresh, setFailure);
  }, [api, last, refresh, route]);
  const people = directory.status === "ready" ? directory.data : [];
  const names = new Map([...(data?.people ?? []), ...people].map((p) => [p.id, p.name]));
  const name = (key: string) => names.get(key) ?? t("thread.unknown");
  const nextStatus = resolved ? "open" : "resolved";
  const commentPath = (id: string) => route + "/comments/" + id;
  const reactionPath = (id: string, emoji: string) =>
    commentPath(id) + "/reactions/" + encodeURIComponent(emoji);
  const action = resolved ? t("thread.reopen") : t("thread.resolve");
  async function change(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setFailure(null);
    try {
      await work();
      reload();
      refresh();
    } catch (e) {
      setFailure(e);
    } finally {
      setBusy(false);
    }
  }
  async function submit(body: CommentBody) {
    if (!route) {
      const result = await api.json("POST", path, Created, { anchor, body });
      created(result.id);
      return;
    }
    if (editing) {
      await api.send("PATCH", commentPath(editing), { body });
      setEditing(null);
    } else await api.json("POST", route + "/comments", Created, { body });
    reload();
    refresh();
  }
  const original = data?.comments.find((m) => m.id === editing)?.body;
  const error =
    failure ??
    (resource.status === "error"
      ? resource.error
      : directory.status === "error"
        ? directory.error
        : null);
  return (
    <section className="cm-thread">
      <header className="cm-head">
        {thread?.number ? (
          <strong>#{thread.number}</strong>
        ) : (
          <strong>{thread ? t("thread.title") : t("pins.new")}</strong>
        )}
        <span className="v-micro">
          {
            {
              board: t("thread.board"),
              area: t("thread.area"),
              node: t("thread.node"),
              element: t("thread.element"),
            }[anchor.kind]
          }
        </span>
        {route && writable ? (
          <Button
            icon
            size="sm"
            variant="ghost"
            aria-label={action}
            tip={action}
            disabled={busy}
            onClick={() =>
              void change(async () => {
                await api.send("PATCH", route, { status: nextStatus });
                if (!resolved) close();
              })
            }
          >
            <Icon name="checkCircle" />
          </Button>
        ) : null}
        <Button icon size="sm" variant="ghost" aria-label={t("thread.close")} onClick={close}>
          <Icon name="close" />
        </Button>
      </header>
      {resolved ? <div className="cm-resolved">{t("thread.resolved")}</div> : null}
      {missing ? <div className="cm-note">{t("pins.missing")}</div> : null}
      {error ? (
        <div className="cm-note" role="alert">
          {errorMessage(error)}
        </div>
      ) : null}
      {route ? (
        <div className="cm-messages" ref={messages}>
          {resource.status === "loading" ? (
            <div className="cm-note" role="status">
              {t("thread.loading")}
            </div>
          ) : null}
          {data?.comments.map((m) => {
            const author = name(m.authorId);
            const agent = m.authorKind === "agent";
            const comment = commentPath(m.id);
            return (
              <article className="cm-msg" key={m.id}>
                <Avatar
                  name={author}
                  initials={author.slice(0, 2).toUpperCase()}
                  agent={agent}
                  size="sm"
                />
                <div className="cm-copy">
                  <div className="cm-by">
                    <strong>{author}</strong>
                    {agent ? <Badge tone="agent">{t("thread.agent")}</Badge> : null}
                    {m.guest ? <Badge>{t("links.guest")}</Badge> : null}
                    <time className="v-micro" dateTime={m.createdAt}>
                      {fmt.date(new Date(m.createdAt), {
                        month: "short",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </time>
                    {m.body && writable && !agent && self === m.authorId ? (
                      <Menu
                        aria-label={t("thread.more")}
                        trigger={
                          <Button icon variant="ghost" size="sm" aria-label={t("thread.more")}>
                            <Icon name="more" />
                          </Button>
                        }
                        items={[
                          { label: t("thread.edit"), onSelect: () => setEditing(m.id) },
                          {
                            label: t("thread.delete"),
                            danger: true,
                            onSelect: () => setDeleting(comment),
                          },
                        ]}
                      />
                    ) : null}
                  </div>
                  {m.body ? (
                    <>
                      <CommentContent nodes={m.body.nodes} name={name} />
                      {m.editedAt ? <span className="v-micro">{t("thread.edited")}</span> : null}
                      <Reactions
                        reactions={m.reactions}
                        self={self}
                        writable={writable && !busy}
                        onToggle={(emoji, add) =>
                          void change(() =>
                            api.send(add ? "PUT" : "DELETE", reactionPath(m.id, emoji)),
                          )
                        }
                      />
                    </>
                  ) : (
                    <em>{t("thread.deleted")}</em>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      ) : null}
      {writable && (!route || data) ? (
        <CommentComposer
          key={editing ?? "reply"}
          {...(original ? { initial: original, cancel: () => setEditing(null) } : {})}
          selfName={user?.name || names.get(self) || user?.email.split("@")[0]}
          reply={!!route}
          people={people}
          name={name}
          onSend={submit}
        />
      ) : null}
      <Modal
        open={!!deleting}
        onOpenChange={(next) => {
          if (!next) setDeleting(null);
        }}
        title={t("thread.confirm")}
        size="sm"
        footer={
          <>
            <Button onClick={() => setDeleting(null)}>{t("thread.cancel")}</Button>
            <Button
              variant="danger"
              disabled={busy}
              onClick={() => {
                if (deleting)
                  void change(async () => {
                    await api.send("DELETE", deleting);
                    setDeleting(null);
                    setEditing(null);
                  });
              }}
            >
              {t("thread.delete")}
            </Button>
          </>
        }
      >
        {t("thread.warning")}
      </Modal>
    </section>
  );
}
