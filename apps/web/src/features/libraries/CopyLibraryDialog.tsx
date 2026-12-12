import { CopyPrefix } from "@virta/schema";
import { useId, useState } from "react";
import { isApiError } from "../../app/api-client";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useT } from "../../i18n/hooks";
import { Button, Checkbox, Input, Modal, Select, Text } from "../../ui";
import {
  CopyPreviewSchema,
  linksApi,
  type Link,
  type Library,
  type LibraryVersion,
} from "./libraries-api";

export function CopyLibraryDialog({
  library,
  versions,
  projectId,
  link,
  prefixes,
  onCopied,
  onClose,
}: {
  library: Library;
  versions: LibraryVersion[];
  projectId: string;
  link: Link | null;
  prefixes: string[];
  onCopied: () => void;
  onClose: () => void;
}) {
  const t = useT("common");
  const api = useApi();
  const errorMessage = useErrorMessage();
  const form = useId();
  const hint = useId();
  const replaceHint = useId();
  const [versionId, setVersion] = useState(
    link?.pinned?.id ?? link?.latest?.id ?? versions[0]?.id ?? "",
  );
  const { resource: preview, reload } = useApiResource(
    linksApi(api, projectId).previewPath(library.id, versionId),
    CopyPreviewSchema,
  );
  const [prefix, setPrefix] = useState(library.prefix + "-copy");
  const [name, setName] = useState(
    t("libraries.copy.defaultName", { name: library.name }).slice(0, 120),
  );
  const [replace, setReplace] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const prefixError = !CopyPrefix.safeParse(prefix).success
    ? t("libraries.copy.invalid")
    : prefixes.includes(prefix)
      ? t("libraries.create.prefixTaken")
      : "";
  async function submit() {
    if (busy || prefixError || !name.trim() || preview.status !== "ready") return;
    setBusy(true);
    setError("");
    try {
      await linksApi(api, projectId).copy(library.id, {
        name: name.trim(),
        prefix,
        versionId,
        replace: replace && !!link,
      });
      onCopied();
    } catch (failure) {
      setError(
        isApiError(failure) &&
          failure.code === "conflict" &&
          typeof failure.details === "object" &&
          failure.details &&
          "field" in failure.details &&
          failure.details.field === "prefix"
          ? t("libraries.create.prefixTaken")
          : errorMessage(failure),
      );
      setBusy(false);
    }
  }
  return (
    <Modal
      open
      size="md"
      title={t("libraries.copy.title")}
      description={t("libraries.copy.description")}
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      footer={
        <>
          <Button disabled={busy} onClick={onClose}>
            {t("actions.cancel")}
          </Button>
          <Button
            type="submit"
            form={form}
            variant="primary"
            disabled={busy || !!prefixError || !name.trim() || preview.status !== "ready"}
          >
            {t("libraries.copy.submit")}
          </Button>
        </>
      }
    >
      <form
        className="cl-copy-form"
        id={form}
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="cl-copy-form__fields">
          <label className="v-label" htmlFor={form + "-version"}>
            {t("libraries.copy.version")}
          </label>
          <Select
            id={form + "-version"}
            value={versionId}
            onChange={(event) => setVersion(event.target.value)}
          >
            {versions.map((version) => (
              <option key={version.id} value={version.id}>
                {t("libraries.copy.versionNumber", { number: version.number })}
              </option>
            ))}
          </Select>
          <label className="v-label" htmlFor={form + "-name"}>
            {t("libraries.fields.name")}
          </label>
          <Input
            id={form + "-name"}
            value={name}
            maxLength={120}
            onChange={(event) => setName(event.target.value)}
          />
          <label className="v-label" htmlFor={form + "-prefix"}>
            {t("libraries.fields.prefix")}
          </label>
          <Input
            className="v-mono"
            id={form + "-prefix"}
            value={prefix}
            spellCheck={false}
            aria-invalid={!!prefixError}
            aria-describedby={hint}
            maxLength={32}
            onChange={(event) => setPrefix(event.target.value)}
          />
          <Text id={hint} variant="micro">
            {prefixError ||
              (replace ? t("libraries.copy.replacePrefix") : t("libraries.copy.keepPrefix"))}
          </Text>
        </div>
        <Text variant="label">{t("libraries.copy.includes")}</Text>
        {preview.status === "loading" && <Text role="status">{t("libraries.loading")}</Text>}
        {preview.status === "error" && (
          <div role="alert">
            <Text>{errorMessage(preview.error)}</Text>
            <Button type="button" onClick={reload}>
              {t("libraries.retry")}
            </Button>
          </div>
        )}
        {preview.status === "ready" && (
          <div className="cl-copy-form__checks">
            <Checkbox checked disabled>
              {t("libraries.copy.components", { count: preview.data.components })}
            </Checkbox>
            <Checkbox checked disabled>
              {t("libraries.copy.tokens", { count: preview.data.tokens })}
            </Checkbox>
            <Checkbox checked disabled>
              {t("libraries.copy.assets", { count: preview.data.assets })}
            </Checkbox>
          </div>
        )}
        <div className="cl-copy-form__replace">
          <Checkbox
            checked={replace && !!link}
            disabled={!link}
            aria-describedby={replaceHint}
            onChange={(event) => setReplace(event.target.checked)}
          >
            {t("libraries.copy.replace")}
          </Checkbox>
          {preview.status === "ready" && (
            <Text id={replaceHint} variant="micro">
              {t("libraries.copy.replaceHint", {
                count: preview.data.instances,
                name: library.name,
              })}
            </Text>
          )}
        </div>
        <Text variant="mono" tone="muted" className="cl-copy-form__origin">
          {t("libraries.copy.origin", {
            id: library.id,
            number: versions.find((v) => v.id === versionId)?.number,
          })}
        </Text>
        {error && <Text role="alert">{error}</Text>}
      </form>
    </Modal>
  );
}
