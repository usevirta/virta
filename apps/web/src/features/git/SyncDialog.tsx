import { useEffect, useState } from "react";
import { z } from "zod";
import { useApi } from "../../app/api-context";
import { initialsOf } from "../../app/layout/initials";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useFormat, useT } from "../../i18n/hooks";
import {
  Avatar,
  Badge,
  Button,
  Checkbox,
  Icon,
  Input,
  Select,
  Spacer,
  Stack,
  Text,
} from "../../ui";
import { versions } from "../export/export-model";

function openResult(url: string | null) {
  if (url) window.open(url, "_blank", "noopener,noreferrer");
}

const historySchema = z.object({
  author: z.string(),
  history: z.array(
    z.object({
      id: z.uuid(),
      createdAt: z.iso.datetime(),
      message: z.string(),
      author: z.string().nullable(),
      actorKind: z.enum(["user", "agent"]).nullish(),
      profile: z.enum(["static", "vite", "agent"]),
      status: z.enum(["queued", "running", "succeeded", "failed"]),
      proposePullRequest: z.boolean(),
      url: z.url({ protocol: /^https?$/ }).nullable(),
      sha: z.string().optional(),
      number: z.number().optional(),
    }),
  ),
});

export function useSyncHistory(gitPath: string | null) {
  const { resource, reload } = useApiResource(gitPath ? gitPath + "/sync" : null, historySchema);
  const data = resource.status === "ready" ? resource.data : null;
  const [submittedFrom, setSubmittedFrom] = useState<typeof data>(null);
  const pending =
    data &&
    (data === submittedFrom ||
      data.history.some((item) => item.status === "queued" || item.status === "running"));
  useEffect(() => {
    if (!pending) return;
    const timer = setTimeout(reload, 1500);
    return () => clearTimeout(timer);
  }, [data, pending, reload]);
  return { resource, reload, pending, setSubmittedFrom, latest: data?.history[0] };
}

export function SyncDialog({
  history,
  selectedVersion,
  gitPath,
  connection,
}: {
  history: ReturnType<typeof useSyncHistory>;
  selectedVersion?: string;
  gitPath: string;
  connection: { repo: string; branch: string; pathPrefix: string; exportProfile: string };
}) {
  const api = useApi(),
    t = useT(),
    format = useFormat(),
    describe = useErrorMessage();
  const path = gitPath + "/sync";
  const list = useApiResource(
    selectedVersion !== undefined
      ? null
      : gitPath.replace(/\/git$/, "/versions?kind=named&limit=100"),
    versions,
  );
  const [confirmed, setConfirmed] = useState(false);
  const [localVersion, setVersion] = useState("");
  const version = selectedVersion ?? localVersion;
  const choices = list.resource.status === "ready" ? list.resource.data.items : [];
  const { resource, reload, pending, setSubmittedFrom } = history;
  const [message, setMessage] = useState(""),
    [pr, setPr] = useState(false),
    [submitting, setSubmitting] = useState(false),
    [error, setError] = useState("");
  const data = resource.status === "ready" ? resource.data : null;
  if (resource.status === "error")
    return (
      <Stack>
        <Text role="alert">{describe(resource.error)}</Text>
        <Button onClick={reload}>{t("git.retry")}</Button>
      </Stack>
    );
  if (!data) return <Text role="status">{t("git.loading")}</Text>;
  const latest = data.history[0];
  const blocked = latest?.proposePullRequest === true;
  const busy = submitting || !!pending;
  const submit = async () => {
    setSubmitting(true);
    setError("");
    try {
      await api.json("POST", path, z.object({ id: z.uuid() }), {
        ...(version ? { versionId: version } : {}),
        expected: connection,
        ...(!connection.pathPrefix ? { confirmRoot: confirmed } : {}),
        message: message.trim(),
        pullRequest: pr || blocked,
      });
      setConfirmed(false);
      setSubmittedFrom(data);
      reload();
    } catch (e) {
      setError(describe(e));
    } finally {
      setSubmitting(false);
    }
  };
  return (
    <>
      {blocked && (
        <div className="git-notice git-notice--warn git-notice--lg" role="alert">
          <Icon name="warning" />
          <div>{t("git.external")}</div>
        </div>
      )}
      <section className="git-sec">
        <h3 className="git-h">{t("git.syncNow")}</h3>
        <div className="git-form">
          {choices.length > 0 && (
            <label>
              <span className="v-label">{t("exports.version")}</span>
              <Select
                disabled={busy}
                value={version}
                onChange={(event) => {
                  const id = event.target.value;
                  setVersion(id);
                  setMessage(choices.find((item) => item.id === id)?.name ?? "");
                }}
              >
                <option value="">{t("exports.draft")}</option>
                {choices.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </Select>
            </label>
          )}
          <label>
            <span className="v-label">{t("git.message")}</span>
            <Input
              maxLength={500}
              placeholder={t("git.describe")}
              value={message}
              disabled={busy}
              onChange={(event) => setMessage(event.target.value)}
            />
          </label>
          <div className="git-form__row">
            <span className="v-label">{t("git.options")}</span>
            <div className="git-form__checks">
              {!connection.pathPrefix && (
                <Checkbox
                  checked={confirmed}
                  disabled={busy}
                  onChange={(event) => setConfirmed(event.target.checked)}
                >
                  {t("git.rootWarning")}
                </Checkbox>
              )}
              <Checkbox
                checked={blocked || pr}
                disabled={busy || blocked}
                onChange={(event) => setPr(event.target.checked)}
              >
                {t("git.pr")}
              </Checkbox>
            </div>
          </div>
        </div>
        <div className="git-syncrow">
          <span className="v-micro v-muted">
            {t("git.author", {
              author: data.author,
              profile: t(`git.${connection.exportProfile}`),
              path: connection.pathPrefix || "/",
            })}
          </span>
          <Spacer />
          <Button
            variant="primary"
            disabled={busy || !message.trim() || (!connection.pathPrefix && !confirmed)}
            onClick={() => void submit()}
          >
            <Icon name="upload" />
            {busy
              ? t("git.running")
              : blocked
                ? t("git.propose")
                : pr
                  ? t("git.openPr")
                  : t("git.syncNow")}
          </Button>
        </div>
        {error && <Text role="alert">{error}</Text>}
      </section>
      <section className="git-sec">
        <h3 className="git-h">{t("git.history")}</h3>
        <div className="git-hist" aria-live="polite">
          {!latest && <Text tone="muted">{t("git.noSync")}</Text>}
          {data.history.map((item) => (
            <div className="git-hrow" key={item.id}>
              <span className="git-hic">
                <Icon name={item.number ? "git" : item.status === "failed" ? "close" : "check"} />
              </span>
              <div className="git-hmain">
                <div className="v-ellipsis" title={item.message}>
                  <b>{item.message}</b>
                </div>
                <div className="v-micro v-muted">
                  {item.author ? (
                    <Avatar
                      agent={item.actorKind === "agent"}
                      size="sm"
                      name={item.author}
                      initials={initialsOf(item.author, "")}
                    />
                  ) : null}
                  <span>{item.author}</span>
                  <span>
                    {format.date(new Date(item.createdAt), {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </span>
                  <span>{t(`git.${item.profile}`)}</span>
                </div>
              </div>
              <Badge
                tone={
                  item.number
                    ? "flow"
                    : item.status === "succeeded"
                      ? "success"
                      : item.status === "failed"
                        ? "danger"
                        : "accent"
                }
              >
                {item.number ? t("git.number", { number: item.number }) : t(`git.${item.status}`)}
              </Badge>
              {item.sha && <span className="v-mono git-sha">{item.sha.slice(0, 7)}</span>}
              {item.url && (
                <Button size="sm" onClick={() => openResult(item.url)}>
                  {t("git.open")}
                </Button>
              )}
            </div>
          ))}
        </div>
      </section>
    </>
  );
}
