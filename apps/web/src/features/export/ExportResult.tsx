import { useEffect, useRef, useState } from "react";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useT } from "../../i18n/hooks";
import { Button, HStack, Icon, Stack, Text } from "../../ui";
import { job } from "./export-model";

function stepIcon(line: string, next: string | undefined, active: boolean) {
  if (line === "warnings" || line.endsWith("_failed") || next === line + "_failed") {
    return "warning";
  }
  return active && !next ? "wait" : "checkCircle";
}

export function ExportResult({
  path,
  close,
  again,
}: {
  path: string;
  close: () => void;
  again: () => void;
}) {
  const api = useApi(),
    t = useT(),
    message = useErrorMessage();
  const { resource, reload } = useApiResource(path, job);
  const [error, setError] = useState("");
  const heading = useRef<HTMLDivElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const result = resource.status === "ready" ? resource.data : null;
  const done = result?.status === "succeeded",
    failed = result?.status === "failed";
  useEffect(() => {
    if (!result || done || failed) return;
    const timer = setTimeout(reload, 1500);
    return () => clearTimeout(timer);
  }, [result, done, failed, reload]);
  async function download() {
    try {
      // The dialog may have been open longer than the URL lifetime.
      const fresh = await api.json("GET", path, job);
      if (!fresh.url) throw new Error("Missing download");
      window.location.assign(fresh.url);
    } catch (e) {
      setError(message(e));
    }
  }
  return (
    <Stack className="export-result">
      <Icon name={failed ? "warning" : done ? "checkCircle" : "wait"} />
      <div tabIndex={-1} ref={heading} role="status">
        <Text variant="h1">{t(`exports.${result?.status ?? "queued"}`)}</Text>
      </div>
      {resource.status === "error" && (
        <HStack role="alert">
          {message(resource.error)}
          <Button onClick={reload}>{t("exports.retry")}</Button>
        </HStack>
      )}
      {error && <Text role="alert">{error}</Text>}
      {result && (
        <Stack className="export-log" role="log" aria-label={t("exports.log")}>
          {result.log.split("\n").map((line, index, steps) => (
            <HStack key={line}>
              <Icon name={stepIcon(line, steps[index + 1], !done && !failed)} />
              <Text>{t(`exports.steps.${line}`)}</Text>
            </HStack>
          ))}
        </Stack>
      )}
      <HStack>
        {(done || failed) && <Button onClick={again}>{t("exports.again")}</Button>}
        <Button onClick={close}>{t("exports.close")}</Button>
        {done && (
          <Button variant="primary" onClick={() => void download()}>
            <Icon name="download" />
            {t("exports.zip")}
          </Button>
        )}
      </HStack>
    </Stack>
  );
}
