import { useState } from "react";
import { z } from "zod";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useFormat, useT } from "../../i18n/hooks";
import { definePanel, type PanelProps } from "../../shell/panels/registry";
import {
  Button,
  Grid,
  HStack,
  Icon,
  Scroll,
  Segmented,
  Select,
  Spacer,
  Stack,
  Text,
  Toggle,
} from "../../ui";
import { choices, exportBody, preview, versions, type Profile } from "./export-model";
import { ExportResult } from "./ExportResult";
import "./export.css";

export const EXPORT_PANEL = "export.dialog";
type Params = { projectId: string };
const profiles = [
  ["static", "globe"],
  ["vite", "code"],
  ["agent", "spark"],
] as const;

export function ExportDialog({ params, close }: PanelProps<Params>) {
  const api = useApi(),
    t = useT(),
    fmt = useFormat(),
    message = useErrorMessage();
  const project = "/projects/" + params?.projectId;
  const path = project + "/exports";
  const [version, setVersion] = useState(""),
    [profile, setProfile] = useState<Profile>("vite");
  const [strip, setStrip] = useState(true),
    [resolve, setResolve] = useState(true),
    [links, setLinks] = useState(true),
    [comments, setComments] = useState(false);
  const [datasets, setDatasets] = useState<Record<string, string>>({}),
    [assets, setAssets] = useState<"local" | "public">("local"),
    [start, setStart] = useState("");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [id, setId] = useState("");
  const [older, setOlder] = useState<z.infer<typeof versions>>();
  const versionsPath = project + "/versions?kind=named&limit=100";
  const list = useApiResource(params ? versionsPath : null, versions);
  const config = useApiResource(
    params ? path + "/options" + (version ? "?versionId=" + version : "") : null,
    choices,
  );
  const data = config.resource.status === "ready" ? config.resource.data : null;
  const history = older ?? (list.resource.status === "ready" ? list.resource.data : null);
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }
  function loadMore() {
    if (!history?.nextCursor) return;
    const url = versionsPath + "&cursor=" + encodeURIComponent(history.nextCursor);
    void run(async () => {
      const next = await api.json("GET", url, versions);
      setOlder({ ...next, items: [...history.items, ...next.items] });
    });
  }
  if (id) return <ExportResult path={path + "/" + id} close={close} again={() => setId("")} />;
  const toggle = (
    key: "strip" | "resolve" | "links" | "comments",
    checked: boolean,
    set: (value: boolean) => void,
  ) => (
    <HStack className="export-option">
      <Stack>
        <Text>{t(`exports.${key}`)}</Text>
        <Text variant="micro" tone="muted">
          {t(`exports.${key}Hint`)}
        </Text>
      </Stack>
      <Spacer />
      <Toggle
        label={t(`exports.${key}`)}
        checked={checked}
        onChange={(event) => set(event.target.checked)}
      />
    </HStack>
  );
  const pages = data?.pages ?? [];
  const files = preview(profile, assets === "local", comments, pages);
  return (
    <Stack className="export-dialog">
      <Grid columns={2} className="export-columns">
        <Stack className="export-config">
          <Text variant="label">{t("exports.version")}</Text>
          <Select
            aria-label={t("exports.version")}
            value={version}
            onChange={(e) => {
              setVersion(e.target.value);
              setDatasets({});
              setStart("");
            }}
          >
            <option value="">{t("exports.draft")}</option>
            {history?.items.map((v) => (
              <option value={v.id} key={v.id}>
                {v.name} · {fmt.date(new Date(v.createdAt))}
              </option>
            ))}
          </Select>
          {history?.nextCursor && (
            <Button disabled={busy} onClick={loadMore}>
              {t("exports.more")}
            </Button>
          )}
          {[list, config].map(
            ({ resource, reload }, i) =>
              resource.status === "error" && (
                <HStack key={i} role="alert">
                  {message(resource.error)}
                  <Button onClick={reload}>{t("exports.retry")}</Button>
                </HStack>
              ),
          )}
          <Text variant="label">{t("exports.profile")}</Text>
          <Grid columns={3} role="group" aria-label={t("exports.profile")}>
            {profiles.map(([key, icon]) => (
              <Button
                className="export-profile"
                key={key}
                active={profile === key}
                onClick={() => setProfile(key)}
              >
                <Icon name={icon} />
                <Text variant="title">{t(`git.${key}`)}</Text>
                <Text variant="micro" tone="muted">
                  {t(`exports.${key}`)}
                </Text>
              </Button>
            ))}
          </Grid>
          <Text variant="label">{t("exports.options")}</Text>
          {toggle("strip", strip, setStrip)}
          {pages.some((page) => page.datasets.length > 0) && toggle("resolve", resolve, setResolve)}
          {resolve &&
            pages
              .filter((page) => page.datasets.length)
              .map((page) => (
                <Stack key={page.id}>
                  <Text>{page.name}</Text>
                  <Select
                    aria-label={t("exports.dataset", { name: page.name })}
                    value={datasets[page.id] ?? page.datasets[0]}
                    onChange={(e) => setDatasets({ ...datasets, [page.id]: e.target.value })}
                  >
                    <option value="">{t("exports.keep")}</option>
                    {page.datasets.map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                  </Select>
                </Stack>
              ))}
          {profile === "static" && toggle("links", links, setLinks)}
          {profile === "static" && !!data?.starts.length && (
            <Select
              aria-label={t("exports.flow")}
              value={start}
              onChange={(e) => setStart(e.target.value)}
            >
              <option value="">{t("exports.flow")}</option>
              {data.starts.map((s) => (
                <option key={s.boardId + "/" + s.startId} value={s.boardId + "/" + s.startId}>
                  {s.name}
                </option>
              ))}
            </Select>
          )}
          {profile === "agent" && toggle("comments", comments, setComments)}
          <Text>{t("exports.assets")}</Text>
          <Text variant="micro" tone="muted">
            {t(
              data?.publicAssets
                ? assets === "public"
                  ? "exports.publish"
                  : "exports.referenced"
                : "exports.private",
            )}
          </Text>
          <Segmented
            block
            aria-label={t("exports.assets")}
            disabled={!data?.publicAssets}
            value={assets}
            onValueChange={setAssets}
            options={[
              { value: "local", label: t("exports.local") },
              { value: "public", label: t("exports.public") },
            ]}
          />
          {pages.some((p) => p.kind === "email") && (
            <HStack className="export-email">
              <Icon name="mail" />
              <Text>{t("exports.email")}</Text>
            </HStack>
          )}
          <Text variant="label">{t("exports.destination")}</Text>
          <HStack>
            <Icon name="download" />
            {t("exports.zip")}
          </HStack>
        </Stack>
        <Stack className="export-preview">
          <HStack>
            <Text variant="title">{t("exports.preview")}</Text>
            <Spacer />
            <Text variant="micro">{t(`git.${profile}`)}</Text>
          </HStack>
          <Scroll>
            <Stack>
              {files.map((file) => (
                <HStack key={file}>
                  <Icon name={file.endsWith("/") ? "folder" : "code"} />
                  <Text variant="mono">{file}</Text>
                </HStack>
              ))}
            </Stack>
          </Scroll>
        </Stack>
      </Grid>
      <HStack className="export-footer">
        {error ? (
          <Text role="alert">{error}</Text>
        ) : (
          <>
            <Icon name="lock" />
            <Text variant="micro">{t("exports.permission")}</Text>
          </>
        )}
        <Spacer />
        <Button onClick={close}>{t("exports.cancel")}</Button>
        <Button
          variant="primary"
          disabled={!data || busy}
          onClick={() =>
            void run(async () => {
              if (!data) return;
              const body = exportBody(profile, version, data, {
                strip,
                resolve,
                datasets,
                links,
                comments,
                assets,
                start,
              });
              setId((await api.json("POST", path, z.object({ id: z.uuid() }), body)).id);
            })
          }
        >
          <Icon name="download" />
          {t("exports.run")}
        </Button>
      </HStack>
    </Stack>
  );
}
definePanel<Params>({
  id: EXPORT_PANEL,
  titleKey: "exports.title",
  placement: "modal",
  size: "xl",
  icon: "download",
  component: ExportDialog,
});
