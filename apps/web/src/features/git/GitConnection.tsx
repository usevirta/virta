import { useState } from "react";
import { z } from "zod";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useFormat, useT } from "../../i18n/hooks";
import { definePanel, type PanelProps } from "../../shell/panels/registry";
import {
  Badge,
  Button,
  Checkbox,
  cx,
  Field,
  Toggle,
  Icon,
  Input,
  Segmented,
  Select,
  Spacer,
  Text,
  Tab,
  TabList,
  TabPanel,
  Tabs,
} from "../../ui";
import { useSyncHistory, SyncDialog } from "./SyncDialog";
import "./git.css";

const FUTURE_PROVIDERS = ["gitlab", "gitea"] as const;

const syncTab = "sync",
  settingsTab = "settings";
const repository = z.object({ repo: z.string(), branch: z.string() });
const settings = repository.extend({
  pathPrefix: z.string(),
  autoSync: z.boolean().default(false),
  exportProfile: z.enum(["static", "vite", "agent"]),
});
export const gitStatus = z.object({ configured: z.boolean(), connection: settings.nullable() });
type Params = { projectId: string; allowed: boolean; onSettingsChanged?: () => void };
export const GIT_PANEL = "git.connection";

export function GitConnection({ params }: PanelProps<Params>) {
  const t = useT(),
    message = useErrorMessage();
  const path = "/projects/" + (params?.projectId ?? "") + "/git";
  const { resource, reload } = useApiResource(params?.allowed ? path : null, gitStatus);
  if (!params?.allowed) return <Text>{t("git.roles")}</Text>;
  if (resource.status === "loading") return <Text role="status">{t("git.loading")}</Text>;
  if (resource.status === "error") return <Text role="alert">{message(resource.error)}</Text>;
  return (
    <SettingsForm
      key={JSON.stringify(resource.data)}
      path={path}
      {...resource.data}
      startInSettings={!!params.onSettingsChanged}
      reload={() => {
        reload();
        params.onSettingsChanged?.();
      }}
    />
  );
}

function SettingsForm({
  path,
  configured,
  connection,
  reload,
  startInSettings,
}: z.infer<typeof gitStatus> & { startInSettings: boolean; path: string; reload: () => void }) {
  const t = useT(),
    api = useApi(),
    message = useErrorMessage();
  const [draft, setDraft] = useState(connection);
  const [confirmed, setConfirmed] = useState(false);
  const root = draft && !draft.pathPrefix.replace(/\/$/, "");

  const [repos, setRepos] = useState<z.infer<typeof repository>[]>(connection ? [connection] : []);
  const [busy, setBusy] = useState(false),
    [waiting, setWaiting] = useState(false),
    [error, setError] = useState(""),
    [confirm, setConfirm] = useState(false);
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };
  const install = () => {
    const popup = window.open("about:blank", "_blank");
    if (!popup) {
      setError(t("git.popup"));
      return;
    }
    popup.opener = null;
    void run(async () => {
      try {
        const { url } = await api.json(
          "POST",
          path + "/install",
          z.object({ url: z.url({ protocol: /^https?$/ }) }),
        );
        popup.location.replace(url);
        setWaiting(true);
      } catch (e) {
        popup.close();
        throw e;
      }
    });
  };
  const list = () =>
    run(async () => {
      const items = await api.json("GET", path + "/repositories", z.array(repository));
      const first = items[0];
      if (!first) {
        setError(t("git.empty"));
        return;
      }
      setRepos(items);
      setWaiting(false);
      setConfirmed(false);
      setDraft({
        ...first,
        autoSync: false,
        pathPrefix: connection?.pathPrefix ?? "",
        exportProfile: connection?.exportProfile ?? "static",
      });
    });
  const fmt = useFormat();
  const history = useSyncHistory(configured && connection ? path : null);
  const latest = history.latest;
  const notice = !configured ? "warn" : connection ? "ok" : "info";
  return (
    <div className="git-root">
      <div className={cx("git-notice", `git-notice--${notice}`)} role="status">
        <Icon name={!configured ? "warning" : connection ? "checkCircle" : "git"} />
        <div>
          {!configured ? (
            t("git.disabled")
          ) : connection ? (
            <>
              <b>
                {t("git.connectedTo")} <span className="v-mono">{connection.repo}</span>
              </b>{" "}
              {t("git.connectedRest", {
                branch: connection.branch,
                path: connection.pathPrefix || "/",
              })}
              {latest ? (
                <div className="v-micro">
                  {t("git.lastSync")}{" "}
                  <time dateTime={latest.createdAt}>
                    {fmt.date(new Date(latest.createdAt), {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </time>{" "}
                  · {latest.actorKind === "agent" && t("git.agent") + " · "}
                  {latest.author ?? "—"} · {t(`git.${latest.status}`)}{" "}
                  {latest.sha && (
                    <span className="v-mono" title={latest.sha}>
                      {latest.sha.slice(0, 7)}
                    </span>
                  )}
                </div>
              ) : history.resource.status === "ready" ? (
                <div className="v-micro">{t("git.never")}</div>
              ) : null}
            </>
          ) : (
            t("git.intro")
          )}
        </div>
      </div>
      <Tabs defaultValue={!startInSettings && connection && configured ? syncTab : settingsTab}>
        <TabList aria-label={t("git.title")} className="git-tabs">
          <Tab value={syncTab} disabled={!connection || !configured}>
            {t("git.sync")}
          </Tab>
          <Tab value={settingsTab}>{t("git.settings")}</Tab>
        </TabList>
        <TabPanel value={syncTab}>
          {connection && <SyncDialog history={history} gitPath={path} connection={connection} />}
        </TabPanel>
        <TabPanel value={settingsTab}>
          <section className="git-sec">
            <h3 className="git-h">{t("git.provider")}</h3>
            <div className="git-prov">
              <button
                type="button"
                className="git-profile is-active"
                disabled={!configured || busy}
                onClick={install}
              >
                <Icon name="git" />
                <b>{t("git.github")}</b>
                <span>{t("git.githubHint")}</span>
              </button>
              {FUTURE_PROVIDERS.map((provider) => (
                <button type="button" className="git-profile" disabled key={provider}>
                  <Icon name="lock" />
                  <b>
                    {t(`git.${provider}`)} <Badge>{t("git.later")}</Badge>
                  </b>
                  <span>{t("git.unavailable")}</span>
                </button>
              ))}
            </div>
          </section>
          {waiting && (
            <div className="git-notice git-notice--info" role="status">
              <Icon name="history" />
              <div>{t("git.wait")}</div>
              <Button variant="primary" disabled={busy} onClick={() => void list()}>
                {t("git.continue")}
              </Button>
            </div>
          )}
          {draft && (
            <section className="git-sec">
              <h3 className="git-h">{t("git.repo")}</h3>
              <div className="git-form">
                <label>
                  <span className="v-label">{t("git.repo")}</span>
                  <Select
                    disabled={busy}
                    value={draft.repo}
                    onChange={(event) => {
                      const selected = repos.find((item) => item.repo === event.target.value);
                      setConfirmed(false);
                      if (selected) setDraft({ ...draft, ...selected });
                    }}
                  >
                    {repos.map((item) => (
                      <option key={item.repo}>{item.repo}</option>
                    ))}
                  </Select>
                </label>
                <label>
                  <span className="v-label">{t("git.branch")}</span>
                  <Input
                    disabled={busy}
                    maxLength={255}
                    value={draft.branch}
                    onChange={(e) => {
                      setConfirmed(false);
                      setDraft({ ...draft, branch: e.target.value });
                    }}
                  />
                </label>
                <span className="v-label" aria-hidden="true">
                  {t("git.path")}
                </span>
                <Field
                  className="git-path"
                  pre={<Icon name="folder" />}
                  aria-label={t("git.path")}
                  disabled={busy}
                  maxLength={512}
                  value={draft.pathPrefix}
                  onChange={(e) => {
                    setConfirmed(false);
                    setDraft({ ...draft, pathPrefix: e.target.value });
                  }}
                />
                <span className="v-label" aria-hidden="true">
                  {t("git.profile")}
                </span>
                <Segmented
                  block
                  aria-label={t("git.profile")}
                  value={draft.exportProfile}
                  disabled={busy}
                  onValueChange={(exportProfile) => setDraft({ ...draft, exportProfile })}
                  options={settings.shape.exportProfile.options.map((profile) => ({
                    value: profile,
                    label: t(`git.${profile}`),
                  }))}
                />
              </div>
              <p className="v-micro v-muted git-hint">{t("git.pushHint")}</p>
            </section>
          )}
          {draft && (
            <section className="git-sec">
              <div className="git-opt">
                <div>
                  <div className="git-opt__t">{t("git.auto")}</div>
                  <div className="v-micro v-muted">{t("git.autoHint")}</div>
                </div>
                <Toggle
                  label={t("git.auto")}
                  checked={draft.autoSync}
                  disabled={busy}
                  onChange={(event) => setDraft({ ...draft, autoSync: event.target.checked })}
                />
              </div>
            </section>
          )}
          {root && (
            <section className="git-sec">
              <Checkbox
                checked={confirmed}
                disabled={busy}
                onChange={(event) => setConfirmed(event.target.checked)}
              >
                {t("git.rootWarning")}
              </Checkbox>
            </section>
          )}
          {error && (
            <p className="git-sec" role="alert">
              {error}
            </p>
          )}
          <div className="git-foot">
            {connection ? (
              <Button
                variant="danger"
                disabled={busy}
                onClick={() => {
                  if (!confirm) {
                    setConfirm(true);
                    return;
                  }
                  void run(async () => {
                    await api.send("DELETE", path);
                    reload();
                  });
                }}
              >
                {confirm ? t("git.confirm") : t("git.disconnect")}
              </Button>
            ) : (
              <span className="v-micro v-muted git-foot__note">
                <Icon name="lock" />
                {t("git.roles")}
              </span>
            )}
            {confirm && <Button onClick={() => setConfirm(false)}>{t("git.cancel")}</Button>}
            <Spacer />
            {draft ? (
              <Button
                variant="primary"
                disabled={
                  !configured || busy || !draft.branch.trim() || waiting || (!!root && !confirmed)
                }
                onClick={() =>
                  void run(async () => {
                    await api.send("PUT", path, root ? { ...draft, confirmRoot: true } : draft);
                    reload();
                  })
                }
              >
                {t("git.save")}
              </Button>
            ) : (
              <Button variant="primary" disabled={!configured || busy || waiting} onClick={install}>
                <Icon name="git" />
                {t("git.install")}
              </Button>
            )}
          </div>
        </TabPanel>
      </Tabs>
    </div>
  );
}
definePanel<Params>({
  id: GIT_PANEL,
  titleKey: "git.title",
  icon: "git",
  placement: "modal",
  size: "lg",
  component: GitConnection,
});
