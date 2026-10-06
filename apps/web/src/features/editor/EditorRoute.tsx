import { useEffect, useState } from "react";
import { SubdocPoolContext } from "../../collab/usePageSource";
import { useProjectDoc } from "../../collab/useProjectDoc";
import { useT } from "../../i18n/hooks";
import { Badge, Button, EmptyState, Icon } from "../../ui";
import { BoardsDebugView } from "./BoardsDebugView";
import { ReloadRequired } from "./ReloadRequired";
import { SyncChip } from "./SyncChip";
import type { Project } from "../projects/project-schemas";
import "./editor.css";

type Props = {
  project: Project;
  /** Leaves the project (back to its workspace). */
  onLeave: () => void;
  /** How long the first sync may take before the editor offers a retry. */
  connectTimeoutMs?: number;
};

/** The first sync normally takes well under a second; this is a slow link or a down server. */
export const CONNECT_TIMEOUT_MS = 15_000;

/** Opens the project's collab document and renders what the editor will grow from. */
export function EditorRoute({ project, onLeave, connectTimeoutMs = CONNECT_TIMEOUT_MS }: Props) {
  const t = useT("common");
  const [attempt, setAttempt] = useState(0);
  const [timedOut, setTimedOut] = useState(false);
  const doc = useProjectDoc(project.rootDocId, attempt);
  const waiting = doc.openable === null && !doc.denied && doc.failure === null;

  // A project that never syncs (server down, blocked socket) must not spin forever.
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => {
      setTimedOut(true);
    }, connectTimeoutMs);
    return () => {
      clearTimeout(timer);
    };
  }, [waiting, attempt, connectTimeoutMs]);

  const retry = () => {
    setTimedOut(false);
    setAttempt((n) => n + 1);
  };

  if (doc.denied) {
    return (
      <EmptyState icon="lock" title={t("editor.denied.title")} role="alert">
        {t("editor.denied.body")}
      </EmptyState>
    );
  }
  if (doc.failure === "unsupported") return <ReloadRequired onLeave={onLeave} />;
  if (doc.failure === "failed") {
    return (
      <EmptyState
        icon="error"
        title={t("editor.failed.title")}
        role="alert"
        action={
          <Button variant="primary" onClick={retry}>
            {t("editor.retry")}
          </Button>
        }
      >
        {t("editor.failed.body")}
      </EmptyState>
    );
  }
  // The version check waits for the first sync: before it the document is empty, not old.
  if (doc.openable === false) return <ReloadRequired onLeave={onLeave} />;

  // Page sources open on demand through the pool (frames, code editor); never here.
  return (
    <SubdocPoolContext value={doc.subdocs}>
      <div className="ed" role="region" aria-label={t("editor.region")}>
        <div className="ed__bar">
          <SyncChip status={doc.status} />
          {doc.readOnly ? (
            <Badge>
              <Icon name="lock" size="sm" />
              {t("editor.readOnly")}
            </Badge>
          ) : null}
        </div>
        {doc.project && doc.openable ? (
          <BoardsDebugView project={doc.project} readOnly={doc.readOnly} />
        ) : waiting && timedOut ? (
          <EmptyState
            icon="cloudOff"
            title={t("editor.slow.title")}
            action={
              <Button variant="primary" onClick={retry}>
                {t("editor.retry")}
              </Button>
            }
          >
            {t("editor.slow.body")}
          </EmptyState>
        ) : (
          <p role="status" className="v-muted ed__loading">
            {t("editor.loading")}
          </p>
        )}
      </div>
    </SubdocPoolContext>
  );
}
