import { AUDIT_ACTIONS } from "@virta/schema";
import { useId, useState } from "react";
import { z } from "zod";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useFormat, useT } from "../../i18n/hooks";
import { Button, Table } from "../../ui";
import { MemberListSchema } from "./workspace-schemas";

const knownActions = new Set<string>(AUDIT_ACTIONS);
const AuditPage = z.object({
  items: z.array(
    z.object({
      id: z.number(),
      actorId: z.string().nullable(),
      actorKind: z.enum(["user", "agent"]),
      action: z.string(),
      createdAt: z.iso.datetime(),
    }),
  ),
  nextCursor: z.string().nullable(),
});

export function WorkspaceActivity({ workspaceId }: { workspaceId: string }) {
  const titleId = useId();
  const t = useT("common");
  const format = useFormat();
  const api = useApi();
  const errorMessage = useErrorMessage();
  const path = `/workspaces/${workspaceId}/audit?limit=10`;
  const { resource, reload, setData } = useApiResource(path, AuditPage);
  const { resource: members } = useApiResource(
    `/workspaces/${workspaceId}/members`,
    MemberListSchema,
  );
  const names = new Map(
    members.status === "ready"
      ? members.data.map((member) => [member.userId, member.name || member.email])
      : [],
  );
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState("");
  const page = resource.status === "ready" ? resource.data : null;

  async function loadMore() {
    if (!page?.nextCursor || loadingMore) return;
    setLoadingMore(true);
    setError("");
    try {
      const next = await api.json(
        "GET",
        `${path}&cursor=${encodeURIComponent(page.nextCursor)}`,
        AuditPage,
      );
      setData((current) => ({
        items: [...current.items, ...next.items],
        nextCursor: next.nextCursor,
      }));
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <section className="ws-settings-section" aria-labelledby={titleId}>
      <div className="v-title" id={titleId}>
        {t("workspaces.settings.activity.title")}
      </div>
      {resource.status === "loading" && (
        <p role="status" className="v-muted">
          {t("auth.loading")}
        </p>
      )}
      {resource.status === "error" && (
        <p role="alert" className="ws-form-error">
          {errorMessage(resource.error)}
          <Button onClick={reload}>{t("libraries.retry")}</Button>
        </p>
      )}
      {page &&
        (page.items.length === 0 ? (
          <p className="v-micro v-muted">{t("workspaces.settings.activity.empty")}</p>
        ) : (
          <Table aria-labelledby={titleId} className="ws-activity">
            <thead>
              <tr>
                <th scope="col">{t("workspaces.settings.activity.when")}</th>
                <th scope="col">{t("workspaces.settings.activity.who")}</th>
                <th scope="col">{t("workspaces.settings.activity.what")}</th>
              </tr>
            </thead>
            <tbody>
              {page.items.map(({ id, actorId, actorKind, action, createdAt }) => {
                const actor = actorId
                  ? (names.get(actorId) ?? actorId)
                  : t("workspaces.settings.activity.unknown");
                return (
                  <tr key={id}>
                    <td>
                      <time dateTime={createdAt}>
                        {format.date(new Date(createdAt), {
                          dateStyle: "medium",
                          timeStyle: "short",
                        })}
                      </time>
                    </td>
                    <td>
                      {actorKind === "agent"
                        ? t("workspaces.settings.activity.agent", { actor })
                        : actor}
                    </td>
                    <td>
                      {knownActions.has(action)
                        ? t(`workspaces.settings.activity.actions.${action}`, {
                            defaultValue: action,
                          })
                        : action}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        ))}
      {error && (
        <p role="alert" className="ws-form-error">
          {error}
        </p>
      )}
      {page?.nextCursor && (
        <Button disabled={loadingMore} onClick={() => void loadMore()}>
          {t(loadingMore ? "auth.loading" : "workspaces.settings.activity.more")}
        </Button>
      )}
    </section>
  );
}
