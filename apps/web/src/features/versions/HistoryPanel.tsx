import { Fragment, useState } from "react";
import { z } from "zod";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useFormat, useT } from "../../i18n/hooks";
import { definePanel, type PanelProps } from "../../shell/panels/registry";
import {
  Avatar,
  Badge,
  Button,
  Divider,
  Dot,
  HStack,
  Icon,
  Menu,
  Modal,
  Segmented,
  Spacer,
  Stack,
  Text,
} from "../../ui";
import { SaveVersionDialog } from "./SaveVersionDialog";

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
export type HistoryParams = {
  projectId: string;
  editable: boolean;
  synced: boolean;
  save?: boolean;
  preview: (id: string, name: string) => void;
};
function Timeline({
  params,
  path,
  filter,
  refresh,
}: {
  params: HistoryParams;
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
  const rows = previous.concat(resource.status === "ready" ? resource.data.items : []);

  return (
    <Stack>
      <HStack>
        <Dot className="version-live-dot" />
        <Text variant="title">{t("versions.current")}</Text>
        {params.synced && <Badge tone="success">{t("versions.autosaving")}</Badge>}
      </HStack>
      {rows.map((v, index) => {
        const previousRow = rows[index - 1];
        const time = new Date(v.createdAt),
          day = fmt.date(time, { dateStyle: "long" }),
          group =
            !previousRow || time.toDateString() !== new Date(previousRow.createdAt).toDateString();
        const label = v.name ?? t("versions.auto");
        return (
          <Fragment key={v.id}>
            {group && (
              <>
                <Divider />
                <Text variant="label">{day}</Text>
              </>
            )}
            <HStack className="version-row">
              <Icon className="version-marker" name={v.kind === "named" ? "star" : "clock"} />
              <Stack className="version-summary">
                <Text variant="title">{label}</Text>
                <HStack>
                  <Text tone="muted">{fmt.date(time, { timeStyle: "short" })}</Text>
                  {v.author && <Avatar size="sm" name={v.author} />}
                  <Text tone="muted">
                    {v.author ?? (v.kind === "auto" ? t("versions.system") : t("versions.unknown"))}
                  </Text>
                </HStack>
                {v.description && <Text tone="muted">{v.description}</Text>}
              </Stack>
              <HStack className="version-actions">
                <Button size="sm" variant="ghost" onClick={() => params.preview(v.id, label)}>
                  <Icon name="eye" />
                  {t("versions.preview")}
                </Button>
                {params.editable && v.kind === "named" && (
                  <Menu
                    trigger={
                      <Button size="sm" icon aria-label={t("versions.manage", { name: label })}>
                        <Icon name="more" />
                      </Button>
                    }
                    items={[
                      { label: t("versions.rename"), onSelect: () => setEditing(v) },
                      { label: t("versions.delete"), danger: true, onSelect: () => setRemove(v) },
                    ]}
                  />
                )}
              </HStack>
            </HStack>
          </Fragment>
        );
      })}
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
      {editing && (
        <SaveVersionDialog
          version={editing}
          path={path}
          onClose={() => setEditing(null)}
          onSaved={refresh}
        />
      )}
      {remove && (
        <Modal
          open
          title={t("versions.delete")}
          description={remove.name ?? ""}
          onOpenChange={(v) => {
            if (!v && !busy) setRemove(null);
          }}
        >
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
          {error && <Text role="alert">{error}</Text>}
        </Modal>
      )}
    </Stack>
  );
}
export function HistoryPanel({ params }: PanelProps<HistoryParams>) {
  const t = useT(),
    [filter, setFilter] = useState<"all" | "named">("all"),
    [epoch, setEpoch] = useState(0),
    [saving, setSaving] = useState(params?.save ?? false);
  if (!params) return null;
  const path = "/projects/" + params.projectId + "/versions";
  return (
    <Stack className="version-history">
      <HStack>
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
            {t("versions.save")}
          </Button>
        )}
      </HStack>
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
    </Stack>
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
