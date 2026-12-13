import { useState } from "react";
import { z } from "zod";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useFormat, useT } from "../../i18n/hooks";
import { openPanel, definePanel, type PanelProps } from "../../shell/panels/registry";
import {
  Badge,
  Button,
  cx,
  HStack,
  Icon,
  Scroll,
  Segmented,
  Select,
  Spacer,
  Text,
  Toggle,
} from "../../ui";
import { gitStatus, GIT_PANEL } from "../git/GitConnection";
import { SyncDialog, useSyncHistory } from "../git/SyncDialog";
import {
  fileTree,
  type FileNode,
  choices,
  exportBody,
  preview,
  versions,
  type Profile,
} from "./export-model";
import { ExportResult } from "./ExportResult";
import "./export.css";

export const EXPORT_PANEL = "export.dialog";
type Params = { projectId: string; allowGit?: boolean };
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
  const [destination, setDestination] = useState<"git" | "zip">("zip");
  const gitOption = { value: "git", label: t("exports.git"), icon: "git" } as const;
  const git = destination === "git" && params?.allowGit;
  const gitPath = project + "/git";
  const state = useApiResource(git ? gitPath : null, gitStatus);
  const connection =
    state.resource.status === "ready" && state.resource.data.configured
      ? state.resource.data.connection
      : null;
  function openSettings() {
    if (params?.allowGit)
      openPanel(GIT_PANEL, {
        projectId: params.projectId,
        allowed: true,
        onSettingsChanged: state.reload,
      });
  }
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
  if (id)
    return (
      <ExportResult
        path={path + "/" + id}
        profile={profile}
        close={close}
        again={() => setId("")}
      />
    );
  const toggle = (
    key: "strip" | "resolve" | "links" | "comments",
    checked: boolean,
    set: (value: boolean) => void,
  ) => (
    <div className="export-opt">
      <div>
        <div className="export-opt__t">{t(`exports.${key}`)}</div>
        <div className="v-micro v-muted">{t(`exports.${key}Hint`)}</div>
      </div>
      <Toggle
        label={t(`exports.${key}`)}
        checked={checked}
        onChange={(event) => set(event.target.checked)}
      />
    </div>
  );
  const pages = data?.pages ?? [];
  const shownProfile = connection?.exportProfile ?? profile;
  const files = preview(shownProfile, git || assets === "local", !git && comments, pages);
  return (
    <div className="export-dialog">
      <div className="export-grid">
        <div className="export-form">
          <section className="export-sec">
            <h3 className="export-h">{t("exports.version")}</h3>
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
          </section>
          <section className="export-sec">
            <h3 className="export-h">{t("exports.destination")}</h3>
            <Segmented
              block
              aria-label={t("exports.destination")}
              value={destination}
              onValueChange={setDestination}
              options={[
                { value: "zip", label: t("exports.zip"), icon: "download" },
                ...(params?.allowGit ? [gitOption] : []),
              ]}
            />
          </section>
          {git ? (
            <>
              {state.resource.status === "error" ? (
                <Text role="alert">{message(state.resource.error)}</Text>
              ) : connection ? (
                <>
                  <GitDestination
                    key={JSON.stringify(connection)}
                    connection={connection}
                    gitPath={gitPath}
                    version={version}
                    settings={openSettings}
                  />
                </>
              ) : state.resource.status === "loading" ? (
                <Text role="status">{t("git.loading")}</Text>
              ) : (
                <div className="export-notice export-notice--action">
                  <span>{t("exports.noGit")}</span>
                  <Button onClick={openSettings}>{t("exports.connect")}</Button>
                </div>
              )}
            </>
          ) : (
            <>
              <section className="export-sec">
                <h3 className="export-h">{t("exports.profile")}</h3>
                <div className="export-profiles" role="group" aria-label={t("exports.profile")}>
                  {profiles.map(([key, icon]) => (
                    <button
                      type="button"
                      className={cx("export-profile", profile === key && "is-active")}
                      key={key}
                      aria-pressed={profile === key}
                      onClick={() => setProfile(key)}
                    >
                      <Icon name={icon} />
                      <b>{t(`git.${key}`)}</b>
                      <span>{t(`exports.${key}`)}</span>
                    </button>
                  ))}
                </div>
              </section>
              <section className="export-sec">
                <h3 className="export-h">{t("exports.options")}</h3>
                <div className="export-opts">
                  {toggle("strip", strip, setStrip)}
                  {pages.some((page) => page.datasets.length > 0) &&
                    toggle("resolve", resolve, setResolve)}
                  {resolve &&
                    pages
                      .filter((page) => page.datasets.length)
                      .map((page) => (
                        <div className="export-opt export-opt--sub" key={page.id}>
                          <span className="v-muted">{page.name}</span>
                          <Select
                            size="sm"
                            aria-label={t("exports.dataset", { name: page.name })}
                            value={datasets[page.id] ?? page.datasets[0]}
                            onChange={(e) =>
                              setDatasets({ ...datasets, [page.id]: e.target.value })
                            }
                          >
                            <option value="">{t("exports.keep")}</option>
                            {page.datasets.map((name) => (
                              <option key={name}>{name}</option>
                            ))}
                          </Select>
                        </div>
                      ))}
                  {profile === "static" && toggle("links", links, setLinks)}
                  {profile === "static" && !!data?.starts.length && (
                    <div className="export-opt export-opt--sub">
                      <span className="v-muted">{t("exports.flow")}</span>
                      <Select
                        size="sm"
                        aria-label={t("exports.flow")}
                        value={start}
                        onChange={(e) => setStart(e.target.value)}
                      >
                        <option value="">{t("exports.flowAuto")}</option>
                        {data.starts.map((s) => (
                          <option
                            key={s.boardId + "/" + s.startId}
                            value={s.boardId + "/" + s.startId}
                          >
                            {s.name}
                          </option>
                        ))}
                      </Select>
                    </div>
                  )}
                  {profile === "agent" && toggle("comments", comments, setComments)}
                  <div className="export-opt export-opt--col">
                    <div>
                      <div className="export-opt__t">{t("exports.assets")}</div>
                      <div className="v-micro v-muted">
                        {t(
                          data?.publicAssets
                            ? assets === "public"
                              ? "exports.publish"
                              : "exports.referenced"
                            : "exports.private",
                        )}
                      </div>
                    </div>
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
                  </div>
                </div>
              </section>
              {pages.some((p) => p.kind === "email") && (
                <div className="export-notice">
                  <Icon name="mail" />
                  <div>{t("exports.email")}</div>
                </div>
              )}
            </>
          )}
        </div>
        <aside className="export-tree">
          <div className="export-tree__head">
            <b>{t("exports.preview")}</b>
            <span className="v-micro v-muted">
              {t("exports.fileCount", {
                count: files.filter((file) => !file.endsWith("/")).length,
              })}{" "}
              · {t(`git.${shownProfile}`)}
            </span>
          </div>
          <Scroll className="export-tree__list">
            <FileRows nodes={fileTree(files)} />
          </Scroll>
        </aside>
      </div>
      <div className="export-footer">
        {error ? (
          <Text role="alert">{error}</Text>
        ) : (
          <span className="v-micro v-muted export-footer__l">
            <Icon name="lock" />
            {t("exports.permission")}
          </span>
        )}
        <Spacer />
        <Button onClick={close}>{t("exports.cancel")}</Button>
        {!git && (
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
        )}
      </div>
    </div>
  );
}
function GitDestination({
  connection,
  gitPath,
  version,
  settings,
}: {
  connection: NonNullable<z.infer<typeof gitStatus>["connection"]>;
  gitPath: string;
  version: string;
  settings: () => void;
}) {
  const t = useT();
  const history = useSyncHistory(gitPath);
  return (
    <>
      <section className="export-sec">
        <div className="export-gitdest">
          <span className="v-mono">{connection.repo}</span>
          <Badge>{connection.branch}</Badge>
          <Badge>{connection.pathPrefix || "/"}</Badge>
          <Button size="sm" variant="ghost" onClick={settings}>
            {t("git.settings")}
          </Button>
        </div>
        <div className="v-micro v-muted">
          {t("exports.gitHint", { profile: t(`git.${connection.exportProfile}`) })}
        </div>
      </section>
      <SyncDialog
        key={version}
        gitPath={gitPath}
        connection={connection}
        selectedVersion={version}
        history={history}
      />
    </>
  );
}
function FileRows({ nodes }: { nodes: Map<string, FileNode> }) {
  return Array.from(nodes.values(), (node) => <FileRow key={node.path} node={node} />);
}
function FileRow({ node }: { node: FileNode }) {
  const [expanded, setExpanded] = useState(true);
  const label = <span className="export-tn__n v-mono">{node.name}</span>;
  if (!node.children.size)
    return (
      <div className="export-tn">
        <Icon name={node.name.includes(".") ? "code" : "folder"} />
        {label}
      </div>
    );
  return (
    <>
      <button
        type="button"
        className="export-tn is-dir"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        <Icon name={expanded ? "chevD" : "chevR"} />
        <Icon name="folder" />
        {label}
      </button>
      <div hidden={!expanded} className="export-children">
        <FileRows nodes={node.children} />
      </div>
    </>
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
