import { useEffect, useState } from "react";
import { z } from "zod";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useFormat, useT } from "../../i18n/hooks";
import {
  Badge,
  Button,
  Card,
  CardBody,
  Checkbox,
  Divider,
  HStack,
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
      profile: z.enum(["static", "vite", "agent"]),
      status: z.enum(["queued", "running", "succeeded", "failed"]),
      proposePullRequest: z.boolean(),
      url: z.url({ protocol: /^https?$/ }).nullable(),
      sha: z.string().optional(),
      number: z.number().optional(),
    }),
  ),
});

export function SyncDialog({
  gitPath,
  connection,
}: {
  gitPath: string;
  connection: { repo: string; branch: string; pathPrefix: string; exportProfile: string };
}) {
  const api = useApi(),
    t = useT(),
    format = useFormat(),
    describe = useErrorMessage();
  const path = gitPath + "/sync";
  const list = useApiResource(
    gitPath.replace(/\/git$/, "/versions?kind=named&limit=100"),
    versions,
  );
  const [confirmed, setConfirmed] = useState(false);
  const [version, setVersion] = useState("");
  const choices = list.resource.status === "ready" ? list.resource.data.items : [];
  const { resource, reload } = useApiResource(path, historySchema);
  const [message, setMessage] = useState(""),
    [pr, setPr] = useState(false),
    [submitting, setSubmitting] = useState(false),
    [error, setError] = useState("");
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
    <Stack>
      <Card>
        <CardBody>
          <Stack>
            <Text variant="title">{t("git.syncNow")}</Text>
            {blocked && <Text role="alert">{t("git.external")}</Text>}
            {choices.length > 0 && (
              <label>
                <Text variant="label">{t("exports.version")}</Text>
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
              <Text variant="label">{t("git.message")}</Text>
              <Input
                maxLength={500}
                placeholder={t("git.describe")}
                value={message}
                disabled={busy}
                onChange={(event) => setMessage(event.target.value)}
              />
            </label>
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
            <HStack>
              <Text variant="micro" tone="muted">
                {t("git.author", {
                  author: data.author,
                  profile: t(`git.${connection.exportProfile}`),
                  path: connection.pathPrefix || "/",
                })}
              </Text>
              <Spacer />
              <Button
                variant="primary"
                disabled={busy || !message.trim() || (!connection.pathPrefix && !confirmed)}
                onClick={() => void submit()}
              >
                <Icon name="git" />
                {busy
                  ? t("git.running")
                  : blocked
                    ? t("git.propose")
                    : pr
                      ? t("git.openPr")
                      : t("git.syncNow")}
              </Button>
            </HStack>
            {error && <Text role="alert">{error}</Text>}
          </Stack>
        </CardBody>
      </Card>
      <Text variant="title">{t("git.history")}</Text>
      <Stack aria-live="polite">
        {!latest && <Text tone="muted">{t("git.noSync")}</Text>}
        {data.history.map((item) => (
          <Stack key={item.id}>
            <HStack>
              <Icon name="git" />
              <Stack>
                <Text ellipsis title={item.message}>
                  {item.message}
                </Text>
                <HStack>
                  <Text variant="micro" tone="muted">
                    {item.author}
                  </Text>
                  <Text variant="micro" tone="muted">
                    {format.date(new Date(item.createdAt), {
                      dateStyle: "medium",
                      timeStyle: "short",
                    })}
                  </Text>
                  <Text variant="micro">{t(`git.${item.profile}`)}</Text>
                </HStack>
              </Stack>
              <Spacer />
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
              {item.sha && <Text variant="mono">{item.sha.slice(0, 7)}</Text>}
              {item.url && (
                <Button size="sm" onClick={() => openResult(item.url)}>
                  {t("git.open")}
                </Button>
              )}
            </HStack>
            <Divider />
          </Stack>
        ))}
      </Stack>
    </Stack>
  );
}
