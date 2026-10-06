import { useEffect, useState } from "react";
import { SubdocPoolContext } from "../../collab/usePageSource";
import { useProjectDoc } from "../../collab/useProjectDoc";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { Shell } from "../../shell/Shell";
import { Badge, Button, EmptyState, Icon } from "../../ui";
import { readBoards, sameBoards } from "./boards";
import { BoardsDebugView } from "./BoardsDebugView";
import { BoardsList } from "./BoardsList";
import { ReloadRequired } from "./ReloadRequired";
import { SyncChip } from "./SyncChip";
import type { ShellProps } from "../../shell/shell-context";
import type { Project } from "../projects/project-schemas";
import "./editor.css";

type Props = {
  project: Project;
  /** Leaves the project (back to its workspace). */
  onLeave: () => void;
  /** Workspace crumb and the app's main menu sections (workspace, project, account). */
  chrome?: Pick<ShellProps, "workspace" | "menu">;
  /** How long the first sync may take before the editor offers a retry. */
  connectTimeoutMs?: number;
};

/** The first sync normally takes well under a second; this is a slow link or a down server. */
export const CONNECT_TIMEOUT_MS = 15_000;

/** Opens the project's collab document inside the editor shell. */
export function EditorRoute({
  project,
  onLeave,
  chrome,
  connectTimeoutMs = CONNECT_TIMEOUT_MS,
}: Props) {
  const t = useT("common");
  const [attempt, setAttempt] = useState(0);
  const [timedOut, setTimedOut] = useState(false);
  const [boardId, setBoardId] = useState<string | null>(null);
  const doc = useProjectDoc(project.rootDocId, attempt);
  const waiting = doc.openable === null && !doc.denied && doc.failure === null;
  const boards =
    useYValue(
      doc.project?.boards.y ?? null,
      () => (doc.project ? readBoards(doc.project) : []),
      sameBoards,
    ) ?? [];
  const currentBoard = boards.find((board) => board.id === boardId) ?? boards[0];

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

  const ready = doc.project !== null && doc.openable === true;

  // Page sources open on demand through the pool (frames, code editor); never here.
  return (
    <SubdocPoolContext value={doc.subdocs}>
      <Shell
        aria-label={t("editor.region")}
        workspace={chrome?.workspace ?? null}
        menu={chrome?.menu}
        projectName={project.name}
        boards={ready ? boards : []}
        boardId={currentBoard?.id ?? null}
        onBoardChange={setBoardId}
        saveStatus={
          <>
            <SyncChip status={doc.status} />
            {doc.readOnly ? (
              <Badge>
                <Icon name="lock" size="sm" />
                {t("editor.readOnly")}
              </Badge>
            ) : null}
          </>
        }
        boardsList={
          ready ? (
            <BoardsList
              boards={boards}
              currentId={currentBoard?.id ?? null}
              onSelect={setBoardId}
            />
          ) : null
        }
      >
        <div className="ed">
          {doc.denied ? (
            <EmptyState icon="lock" title={t("editor.denied.title")} role="alert">
              {t("editor.denied.body")}
            </EmptyState>
          ) : doc.failure === "unsupported" || doc.openable === false ? (
            // The version check waits for the first sync: before it the document is empty, not old.
            <ReloadRequired onLeave={onLeave} />
          ) : doc.failure === "failed" ? (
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
          ) : doc.project && ready ? (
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
      </Shell>
    </SubdocPoolContext>
  );
}
