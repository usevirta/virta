import { useEffect, useRef, useState } from "react";
import { useApi } from "../../app/api-context";
import { useApiResource } from "../../app/use-api-resource";
import { useErrorMessage } from "../../app/use-error-message";
import { useT } from "../../i18n/hooks";
import { Button, cx, HStack, Icon, Spacer, Text } from "../../ui";
import { job } from "./export-model";
import type { Profile } from "./export-model";

const STEP_STATE = { fail: "is-fail", current: "is-cur", done: "is-done" } as const;

function stepIcon(line: string, next: string | undefined, active: boolean) {
  if (line === "warnings" || line.endsWith("_failed") || next === line + "_failed") {
    return "warning";
  }
  return active && !next ? "wait" : "checkCircle";
}

export function ExportResult({
  path,
  profile,
  close,
  again,
}: {
  path: string;
  profile: Profile;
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
  const steps = result ? result.log.split("\n") : [];
  const log = (
    <ol className="export-steps" role="log" aria-label={t("exports.log")}>
      {steps.map((line, index) => {
        const icon = stepIcon(line, steps[index + 1], !done && !failed);
        const last = index === steps.length - 1;
        const state =
          icon === "warning"
            ? STEP_STATE.fail
            : icon === "wait" || (last && !done && !failed)
              ? STEP_STATE.current
              : STEP_STATE.done;
        return (
          <li key={line} className={state}>
            <i>
              {state === STEP_STATE.current ? null : (
                <Icon name={icon === "warning" ? "warning" : "check"} />
              )}
            </i>
            {t(`exports.steps.${line}`)}
          </li>
        );
      })}
    </ol>
  );
  const retry = resource.status === "error" && (
    <HStack role="alert">
      {message(resource.error)}
      <Button onClick={reload}>{t("exports.retry")}</Button>
    </HStack>
  );
  if (!done && !failed) {
    // Steps known by the server: queued, compose, zip, upload, ready.
    const pct = Math.min(95, Math.round((steps.length / 5) * 100));
    return (
      <div className="export-run">
        <div className="export-run__head">
          <span className="export-spin">
            <Icon name="history" />
          </span>
          <div tabIndex={-1} ref={heading} role="status">
            <div className="v-title">{t(`exports.${result?.status ?? "queued"}`)}</div>
            <div className="v-micro v-muted">{t(`git.${profile}`)}</div>
          </div>
          <span className="v-spacer" />
          <span className="v-num">{result ? pct : 0}%</span>
        </div>
        <div className="export-bar">
          <i style={{ width: `${result ? pct : 0}%` }} />
        </div>
        {retry}
        {error && <Text role="alert">{error}</Text>}
        {result && log}
        <div className="export-foot">
          <Spacer />
          <Button onClick={close}>{t("exports.close")}</Button>
        </div>
      </div>
    );
  }
  return (
    <div className="export-done">
      <div className={cx("export-done__art", failed && "is-fail")}>
        <Icon name={failed ? "warning" : "checkCircle"} />
      </div>
      <div tabIndex={-1} ref={heading} role="status">
        <Text variant="h1">{t(`exports.${result?.status ?? "failed"}`)}</Text>
      </div>
      <p className="v-muted">{t(`git.${profile}`)}</p>
      {retry}
      {error && <Text role="alert">{error}</Text>}
      {done && (
        <div className="export-done__acts">
          <Button variant="primary" onClick={() => void download()}>
            <Icon name="download" />
            {t("exports.zip")}
          </Button>
        </div>
      )}
      {failed ? (
        <div className="export-logbox">{log}</div>
      ) : (
        <details className="export-logbox">
          <summary>{t("exports.log")}</summary>
          {log}
        </details>
      )}
      <div className="export-foot">
        <Spacer />
        <Button onClick={again}>{t("exports.again")}</Button>
        <Button variant="primary" onClick={close}>
          {t("exports.done")}
        </Button>
      </div>
    </div>
  );
}
