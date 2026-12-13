import { createContext, Fragment, useContext, useState } from "react";
import { z } from "zod";
import { useApi } from "../../app/api-context";
import { initialsOf } from "../../app/layout/initials";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useFormat, useT } from "../../i18n/hooks";
import { definePanel, type PanelProps } from "../../shell/panels/registry";
import {
  Avatar,
  Badge,
  Button,
  cx,
  HStack,
  Icon,
  Menu,
  Modal,
  Segmented,
  Spacer,
  Text,
} from "../../ui";
import { useUser } from "../auth/auth-context";
import { RestoreButton } from "./RestoreButton";
import { SaveVersionDialog } from "./SaveVersionDialog";
import { VersionPreview, type PreviewTarget } from "./VersionPreview";

const item = z.object({
  id: z.uuid(),
  name: z.string().nullable(),
  description: z.string().nullable(),
  createdAt: z.iso.datetime(),
  kind: z.enum(["auto", "named"]),
  author: z.string().nullable(),
});
type Item = z.infer<typeof item>;
const page = z.object({ items: z.array(item), nextCursor: z.string().nullable() });
type HistoryState = {
  projectId: string;
  editable: boolean;
  synced: boolean;
};
export const HistoryContext = createContext<HistoryState | null>(null);
type HistoryParams = { save?: boolean };
function Timeline({
  params,
  path,
  filter,
  refresh,
}: {
  params: HistoryState;
  path: string;
  filter: string;
  refresh: () => void;
}) {
  const t = useT(),
    fmt = useFormat(),
    api = useApi(),
    message = useErrorMessage();
  const [cursor, setCursor] = useState<string | null>(null),
    [previous, setPrevious] = useState<Item[]>([]);
  const [editing, setEditing] = useState<Item | null>(null),
    [remove, setRemove] = useState<Item | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const { resource, reload } = useApiResource(
    path +
      "?limit=50" +
      (filter === "named" ? "&kind=named" : "") +
      (cursor ? "&cursor=" + encodeURIComponent(cursor) : ""),
    page,
  );
  const [target, setTarget] = useState<PreviewTarget | null>(null);
  const rows = previous.concat(resource.status === "ready" ? resource.data.items : []);

  const me = useUser();
  const today = new Date();
  const dayKey = (d: Date) => d.toDateString();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  /** "Today", "Yesterday" or the date: the group heading and the prefix of each row's time. */
  const dayLabel = (d: Date, long: boolean) =>
    dayKey(d) === dayKey(today)
      ? t("versions.today")
      : dayKey(d) === dayKey(yesterday)
        ? t("versions.yesterday")
        : fmt.date(d, long ? { dateStyle: "long" } : { month: "short", day: "numeric" });

  return (
    <div className="version-list">
      {target && (
        <VersionPreview
          key={target.id}
          target={target}
          projectId={params.projectId}
          path={path}
          exit={() => setTarget(null)}
          actions={
            params.editable && (
              <RestoreButton
                preview
                path={path + "/" + target.id}
                name={target.name}
                onRestored={refresh}
              />
            )
          }
        />
      )}
      <div className="version-timeline">
        <div className="version-row version-row--current">
          <span className="version-dot version-dot--live" aria-hidden="true" />
          <div className="version-main">
            <div className="version-title">
              <b>{t("versions.current")}</b>
              {params.synced && <Badge tone="success">{t("versions.autosaving")}</Badge>}
            </div>
            <div className="version-meta">
              <span>{t("versions.now")}</span>
              <span className="version-author">
                <Avatar
                  size="sm"
                  color="me"
                  name={me.name || me.email}
                  initials={initialsOf(me.name, me.email)}
                />
                <span>{me.name || me.email}</span>
              </span>
            </div>
          </div>
        </div>
        {rows.map((v, index) => {
          const previousRow = rows[index - 1];
          const time = new Date(v.createdAt),
            group =
              !previousRow ||
              time.toDateString() !== new Date(previousRow.createdAt).toDateString();
          const label = v.name ?? t("versions.auto");
          const author =
            v.author ?? (v.kind === "auto" ? t("versions.system") : t("versions.unknown"));
          return (
            <Fragment key={v.id}>
              {group && <div className="version-group">{dayLabel(time, true)}</div>}
              <div
                className={cx(
                  "version-row",
                  v.kind === "named" && "is-named",
                  target?.id === v.id && "is-active",
                )}
                onClick={() => setTarget({ id: v.id, name: label })}
              >
                <span className="version-dot" aria-hidden="true">
                  {v.kind === "named" && <Icon name="star" />}
                </span>
                <div className="version-main">
                  <div className="version-title">
                    {v.kind === "named" ? <b>{label}</b> : <span>{label}</span>}
                  </div>
                  <div className="version-meta">
                    <span>
                      {dayLabel(time, false)}, {fmt.date(time, { timeStyle: "short" })}
                    </span>
                    <span className="version-author">
                      {v.author && (
                        <Avatar size="sm" name={v.author} initials={initialsOf(v.author, "")} />
                      )}
                      <span>{author}</span>
                    </span>
                  </div>
                  {v.description && (
                    <div className="v-micro v-faint version-desc">{v.description}</div>
                  )}
                </div>
                <div
                  className="version-actions"
                  onClick={(event) => {
                    event.stopPropagation();
                  }}
                >
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setTarget({ id: v.id, name: label })}
                  >
                    <Icon name="eye" />
                    {t("versions.preview")}
                  </Button>
                  {params.editable && (
                    <RestoreButton path={path + "/" + v.id} name={label} onRestored={refresh} />
                  )}
                  {params.editable && v.kind === "named" && (
                    <Menu
                      trigger={
                        <Button size="sm" icon aria-label={t("versions.manage", { name: label })}>
                          <Icon name="more" />
                        </Button>
                      }
                      items={[
                        { label: t("versions.rename"), onSelect: () => setEditing(v) },
                        {
                          label: t("versions.delete"),
                          danger: true,
                          onSelect: () => {
                            setError("");
                            setRemove(v);
                          },
                        },
                      ]}
                    />
                  )}
                </div>
              </div>
            </Fragment>
          );
        })}
        {filter === "all" && (
          <div className="version-thin">
            <Icon name="info" />
            <span>{t("versions.thinning")}</span>
          </div>
        )}
      </div>
      <div className="version-notes">
        {resource.status === "error" && (
          <Text role="alert">
            {message(resource.error)} <Button onClick={reload}>{t("editor.retry")}</Button>
          </Text>
        )}
        {resource.status === "loading" && <Text role="status">{t("auth.loading")}</Text>}
        {resource.status === "ready" && !rows.length && <Text>{t("versions.empty")}</Text>}
        {resource.status === "ready" && resource.data.nextCursor && (
          <Button
            onClick={() => {
              setPrevious(rows);
              setCursor(resource.data.nextCursor);
            }}
          >
            {t("versions.more")}
          </Button>
        )}
      </div>
      {editing && params.editable && (
        <SaveVersionDialog
          version={editing}
          path={path}
          onClose={() => setEditing(null)}
          onSaved={refresh}
        />
      )}
      {remove && params.editable && (
        <Modal
          open
          title={t("versions.delete")}
          description={remove.name ?? ""}
          onOpenChange={(v) => {
            if (!v && !busy) setRemove(null);
          }}
        >
          <HStack>
            <Spacer />
            <Button disabled={busy} onClick={() => setRemove(null)}>
              {t("versions.cancel")}
            </Button>
            <Button
              variant="danger"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void api.send("DELETE", path + "/" + remove.id).then(refresh, (e: unknown) => {
                  setError(message(e));
                  setBusy(false);
                });
              }}
            >
              {t("versions.delete")}
            </Button>
          </HStack>
          {error && <Text role="alert">{error}</Text>}
        </Modal>
      )}
    </div>
  );
}
export function HistoryPanel({ params: options }: PanelProps<HistoryParams>) {
  const params = useContext(HistoryContext);
  const t = useT(),
    [filter, setFilter] = useState<"all" | "named">("all"),
    [epoch, setEpoch] = useState(0),
    [saving, setSaving] = useState(options?.save ?? false);
  if (!params) return null;
  const path = "/projects/" + params.projectId + "/versions";
  return (
    <div className="version-history">
      <div className="version-bar">
        <Segmented
          aria-label={t("versions.history")}
          value={filter}
          onValueChange={setFilter}
          options={[
            { value: "all", label: t("versions.all") },
            { value: "named", label: t("versions.named") },
          ]}
        />
        <Spacer />
        {params.editable && (
          <Button variant="primary" onClick={() => setSaving(true)}>
            <Icon name="plus" />
            {t("versions.nameThis")}
          </Button>
        )}
      </div>
      <Timeline
        key={filter + epoch}
        params={params}
        path={path}
        filter={filter}
        refresh={() => setEpoch((n) => n + 1)}
      />
      {saving && params.editable && (
        <SaveVersionDialog
          path={path}
          onClose={() => setSaving(false)}
          onSaved={() => {
            setSaving(false);
            setEpoch((n) => n + 1);
          }}
        />
      )}
    </div>
  );
}
definePanel<HistoryParams>({
  id: "versions.history",
  titleKey: "versions.history",
  placement: "drawer",
  size: "lg",
  icon: "history",
  component: HistoryPanel,
});
