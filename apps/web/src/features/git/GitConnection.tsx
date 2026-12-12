import { useState } from "react";
import { z } from "zod";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useT } from "../../i18n/hooks";
import { definePanel, type PanelProps } from "../../shell/panels/registry";
import {
  Button,
  Card,
  CardBody,
  Divider,
  Grid,
  HStack,
  Icon,
  Input,
  Select,
  Spacer,
  Stack,
  Text,
  Tab,
  TabList,
  TabPanel,
  Tabs,
} from "../../ui";
import { SyncDialog } from "./SyncDialog";

const syncTab = "sync",
  settingsTab = "settings";
const repository = z.object({ repo: z.string(), branch: z.string() });
const settings = repository.extend({
  pathPrefix: z.string(),
  exportProfile: z.enum(["static", "vite", "agent"]),
});
const status = z.object({ configured: z.boolean(), connection: settings.nullable() });
type Params = { projectId: string; allowed: boolean };
export const GIT_PANEL = "git.connection";

export function GitConnection({ params }: PanelProps<Params>) {
  const t = useT(),
    message = useErrorMessage();
  const path = "/projects/" + (params?.projectId ?? "") + "/git";
  const { resource, reload } = useApiResource(params?.allowed ? path : null, status);
  if (!params?.allowed) return <Text>{t("git.roles")}</Text>;
  if (resource.status === "loading") return <Text role="status">{t("git.loading")}</Text>;
  if (resource.status === "error") return <Text role="alert">{message(resource.error)}</Text>;
  return (
    <SettingsForm
      key={JSON.stringify(resource.data)}
      path={path}
      {...resource.data}
      reload={reload}
    />
  );
}

function SettingsForm({
  path,
  configured,
  connection,
  reload,
}: z.infer<typeof status> & { path: string; reload: () => void }) {
  const t = useT(),
    api = useApi(),
    message = useErrorMessage();
  const [draft, setDraft] = useState(connection);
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
      setDraft({
        ...first,
        pathPrefix: connection?.pathPrefix ?? "",
        exportProfile: connection?.exportProfile ?? "static",
      });
    });
  return (
    <Stack>
      <Card>
        <CardBody>
          <HStack>
            <Icon name="git" />
            <Text role="status">
              {!configured
                ? t("git.disabled")
                : connection
                  ? t("git.connected", connection)
                  : t("git.intro")}
            </Text>
          </HStack>
        </CardBody>
      </Card>
      <Tabs defaultValue={connection && configured ? syncTab : settingsTab}>
        <TabList aria-label={t("git.title")}>
          <Tab value={syncTab} disabled={!connection || !configured}>
            {t("git.sync")}
          </Tab>
          <Tab value={settingsTab}>{t("git.settings")}</Tab>
        </TabList>
        <TabPanel value={syncTab}>
          {connection && <SyncDialog gitPath={path} connection={connection} />}
        </TabPanel>
        <TabPanel value={settingsTab}>
          <Stack>
            <Text variant="label">{t("git.provider")}</Text>
            <Grid columns={3}>
              <Button active disabled={!configured || busy} onClick={install}>
                <Icon name="git" />
                {t("git.github")}
              </Button>
              <Button disabled>
                <Icon name="lock" />
                {t("git.gitlab")}
              </Button>
              <Button disabled>
                <Icon name="lock" />
                {t("git.gitea")}
              </Button>
            </Grid>
            {waiting && (
              <HStack>
                <Text role="status">{t("git.wait")}</Text>
                <Spacer />
                <Button variant="primary" disabled={busy} onClick={() => void list()}>
                  {t("git.continue")}
                </Button>
              </HStack>
            )}
            {draft && (
              <Grid columns={2}>
                <label>
                  {t("git.repo")}
                  <Select
                    disabled={busy}
                    value={draft.repo}
                    onChange={(event) => {
                      const selected = repos.find((item) => item.repo === event.target.value);
                      if (selected) setDraft({ ...draft, ...selected });
                    }}
                  >
                    {repos.map((item) => (
                      <option key={item.repo}>{item.repo}</option>
                    ))}
                  </Select>
                </label>
                <label>
                  {t("git.branch")}
                  <Input
                    disabled={busy}
                    maxLength={255}
                    value={draft.branch}
                    onChange={(e) => setDraft({ ...draft, branch: e.target.value })}
                  />
                </label>
                <label>
                  {t("git.path")}
                  <Input
                    disabled={busy}
                    maxLength={512}
                    value={draft.pathPrefix}
                    onChange={(e) => setDraft({ ...draft, pathPrefix: e.target.value })}
                  />
                </label>
                <label>
                  {t("git.profile")}
                  <Select
                    disabled={busy}
                    value={draft.exportProfile}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        exportProfile: settings.shape.exportProfile.parse(e.target.value),
                      })
                    }
                  >
                    {settings.shape.exportProfile.options.map((profile) => (
                      <option key={profile} value={profile}>
                        {t(`git.${profile}`)}
                      </option>
                    ))}
                  </Select>
                </label>
              </Grid>
            )}
            {error && <Text role="alert">{error}</Text>}
            <Divider />
            <HStack>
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
                <Text tone="muted">{t("git.roles")}</Text>
              )}
              {confirm && <Button onClick={() => setConfirm(false)}>{t("git.cancel")}</Button>}
              <Spacer />
              {draft ? (
                <Button
                  variant="primary"
                  disabled={!configured || busy || !draft.branch.trim() || waiting}
                  onClick={() =>
                    void run(async () => {
                      await api.send("PUT", path, draft);
                      reload();
                    })
                  }
                >
                  {t("git.save")}
                </Button>
              ) : (
                <Button
                  variant="primary"
                  disabled={!configured || busy || waiting}
                  onClick={install}
                >
                  <Icon name="git" />
                  {t("git.install")}
                </Button>
              )}
            </HStack>
          </Stack>
        </TabPanel>
      </Tabs>
    </Stack>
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
