import { GitSource } from "@virta/schema/git-import";
import { useEffect, useId, useState } from "react";
import { z } from "zod";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useT } from "../../i18n/hooks";
import { Badge, Button, Icon, Input, Prop, Segmented, Select } from "../../ui";

const fields = ["repo", "ref", "entry"] as const;
const Sources = z.array(z.object({ id: z.uuid(), source: GitSource }));
const Build = z.object({
  status: z.enum(["queued", "running", "succeeded", "failed"]),
  log: z.string(),
});
const Run = z.object({ id: z.uuid(), runId: z.uuid() });

export function GitSourceEditor({ projectId }: { projectId: string }) {
  const t = useT("common");
  const errorMessage = useErrorMessage();
  const path = `/projects/${projectId}/git-imports`;
  const { resource, setData, reload } = useApiResource(path, Sources);
  const [selected, setSelected] = useState<string>();
  if (resource.status === "loading") return <p role="status">{t("imports.git.loading")}</p>;
  if (resource.status === "error")
    return (
      <p role="alert">
        {errorMessage(resource.error)} <Button onClick={reload}>{t("libraries.retry")}</Button>
      </p>
    );
  const id = selected ?? resource.data[0]?.id ?? "";
  const current = resource.data.find((item) => item.id === id);
  return (
    <>
      {resource.data.length > 0 && (
        <Select
          aria-label={t("imports.git.nav")}
          value={id}
          onChange={(event) => setSelected(event.target.value)}
        >
          {resource.data.map((item) => (
            <option key={item.id} value={item.id}>
              {item.source.repo} · {item.source.ref} · {item.source.entry}
            </option>
          ))}
          <option value="">{t("imports.git.new")}</option>
        </Select>
      )}
      <GitBuild
        key={id}
        path={path}
        current={current}
        onSave={(next) => {
          setData((rows) => [...rows.filter((row) => row.id !== next.id), next]);
          setSelected(next.id);
        }}
      />
    </>
  );
}

type Source = z.infer<typeof Sources>[number];

function GitBuild({
  path,
  current,
  onSave,
}: {
  path: string;
  current: Source | undefined;
  onSave: (source: Source) => void;
}) {
  const api = useApi();
  const t = useT("common");
  const errorMessage = useErrorMessage();
  const prefix = useId();
  const [source, setSource] = useState<GitSource>(
    current?.source ?? { kind: "git", repo: "", ref: "main", entry: "", build: "none" },
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const endpoint = current ? `${path}/${current.id}` : null;
  const { resource, reload, setData } = useApiResource(endpoint, Build);
  const build = resource.status === "ready" ? resource.data : null;
  const building = build?.status === "queued" || build?.status === "running";
  useEffect(() => {
    if (!building) return;
    const timer = window.setTimeout(reload, 1500);
    return () => window.clearTimeout(timer);
  }, [building, build, reload]);
  const busy = saving || building || (!!current && resource.status === "loading");
  async function submit() {
    if (busy) return;
    if (!GitSource.safeParse(source).success) {
      setError(t("imports.git.invalid"));
      return;
    }
    setSaving(true);
    setError("");
    try {
      const { ref, entry } = source;
      const run =
        current && endpoint
          ? current.source.ref === ref && current.source.entry === entry
            ? await api.json("POST", `${endpoint}/rebuild`, Run)
            : await api.json("PATCH", endpoint, Run, { ref, entry })
          : await api.json("POST", path, Run, source);
      onSave({ id: run.id, source });
      if (current) {
        setData(() => ({ status: "queued", log: "" }));
        reload();
      }
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setSaving(false);
    }
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <div className="imp-card">
        {fields.map((field) => (
          <Prop key={field} label={t(`imports.git.${field}`)} htmlFor={prefix + field}>
            <Input
              id={prefix + field}
              className="v-mono"
              required
              placeholder={
                field === "repo"
                  ? t("imports.git.repoHint")
                  : field === "entry"
                    ? t("imports.git.entryHint")
                    : undefined
              }
              spellCheck={false}
              value={source[field]}
              disabled={busy || (field === "repo" && !!current)}
              onChange={(event) => setSource({ ...source, [field]: event.target.value })}
            />
          </Prop>
        ))}
        <Prop label={t("imports.git.build")}>
          <Segmented
            aria-label={t("imports.git.build")}
            value={source.build}
            disabled={busy || !!current}
            options={[
              { value: "none", label: t("imports.git.none") },
              { value: "vite", label: t("imports.git.vite") },
            ]}
            onValueChange={(value) => setSource({ ...source, build: value })}
          />
        </Prop>
      </div>
      <div className="imp-addrow">
        <span role="status">
          {busy ? (
            <Badge tone="warning">{t("imports.git.building")}</Badge>
          ) : build ? (
            <Badge tone={build.status === "succeeded" ? "success" : "danger"}>
              {t(build.status === "succeeded" ? "imports.git.passed" : "imports.git.failed")}
            </Badge>
          ) : null}
        </span>
        <span className="imp-spacer" />
        <Button type="submit" variant="primary" disabled={busy}>
          <Icon name="replay" />
          {t(busy ? "imports.git.progress" : current ? "imports.git.rebuild" : "imports.git.start")}
        </Button>
      </div>
      {error && <p role="alert">{error}</p>}
      {resource.status === "error" && (
        <p role="alert">
          {errorMessage(resource.error)} <Button onClick={reload}>{t("libraries.retry")}</Button>
        </p>
      )}
      <div className="v-section__head imp-section-head">{t("imports.git.log")}</div>
      <pre className="imp-log v-mono">{build?.log || t("imports.git.logEmpty")}</pre>
    </form>
  );
}
