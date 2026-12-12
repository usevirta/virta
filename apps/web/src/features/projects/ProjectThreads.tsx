import { CommentBody } from "@virta/schema";
import { useState } from "react";
import { z } from "zod";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useT } from "../../i18n/hooks";
import { Badge, Modal, Select } from "../../ui";

const Threads = z.array(z.object({ id: z.uuid() }));
const Thread = z.object({
  comments: z.array(
    z.object({
      id: z.uuid(),
      authorName: z.string(),
      guest: z.boolean(),
      body: CommentBody.nullable(),
    }),
  ),
});

export function ProjectThreads({ projectId, onClose }: { projectId: string; onClose: () => void }) {
  const t = useT("common");
  const message = useErrorMessage();
  const path = "/projects/" + projectId + "/threads";
  const { resource: list } = useApiResource(path, Threads);
  const [selected, select] = useState("");
  const id = selected || (list.status === "ready" && list.data[0]?.id);
  const { resource: thread } = useApiResource(id ? path + "/" + id : null, Thread);
  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("links.threads")}
      size="md"
    >
      {list.status === "error" ? (
        <p role="alert">{message(list.error)}</p>
      ) : list.status === "loading" ? (
        <p role="status">{t("auth.loading")}</p>
      ) : !id ? (
        <p>{t("links.noThreads")}</p>
      ) : (
        <>
          <Select
            aria-label={t("links.threads")}
            value={id}
            onChange={(event) => select(event.target.value)}
          >
            {list.data.map((item, index) => (
              <option key={item.id} value={item.id}>
                {t("links.thread", { number: index + 1 })}
              </option>
            ))}
          </Select>
          {thread.status === "error" ? (
            <p role="alert">{message(thread.error)}</p>
          ) : thread.status === "loading" ? (
            <p role="status">{t("auth.loading")}</p>
          ) : (
            thread.data.comments.map(
              ({ id, authorName, guest, body }) =>
                body && (
                  <article key={id}>
                    <strong>{authorName}</strong> {guest && <Badge>{t("links.guest")}</Badge>}
                    <p>
                      {body.nodes
                        .map((node) =>
                          node.type === "text"
                            ? node.text
                            : node.type === "mention"
                              ? "@" + node.userId
                              : "[" + t("links.image") + "]",
                        )
                        .join("")}
                    </p>
                  </article>
                ),
            )
          )}
        </>
      )}
    </Modal>
  );
}
