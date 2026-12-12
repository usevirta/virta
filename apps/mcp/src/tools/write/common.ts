import { can, projectDoc, type ProjectRole, type ProjectDocAccessor } from "@virta/schema";
import { findLiveAgentSession } from "@virta/schema/agent-sessions";
import { ForbiddenError, ValidationError } from "@virta/schema/errors";
import type { AgentSession } from "../../session/agent-session";
import type { Db } from "@virta/schema/db";

export const writeHints = (destructiveHint: boolean) => ({
  readOnlyHint: false,
  destructiveHint,
  idempotentHint: false,
});

export async function assertWrite(db: Db, agent: AgentSession) {
  const live = await findLiveAgentSession(db, agent.id);
  if (
    !live ||
    live.workspaceId !== agent.workspaceId ||
    (agent.libraryId
      ? live.libraryId !== agent.libraryId
      : live.projectId !== agent.projectId ||
        !can(live.projectRole, "editProject") ||
        !live.scopes.includes("write"))
  )
    throw new ForbiddenError();
  return live;
}

export async function changeProject<T>(
  db: Db,
  agent: AgentSession,
  edit: (root: ProjectDocAccessor, role: ProjectRole) => T,
  beforeChange?: () => Promise<void>,
): Promise<T> {
  const live = await assertWrite(db, agent);
  let result!: T;
  await agent.transact(
    agent.rootDocId,
    (doc) => {
      result = edit(projectDoc(doc), live.projectRole);
    },
    { beforeChange },
  );
  return result;
}

export function invalid(message: string) {
  return new ValidationError([{ path: [], code: "invalid_input", message }], message);
}

export const MAX_WRITE_CHARS = 128 * 1024;
export function checkSize(value: unknown) {
  if (JSON.stringify(value).length > MAX_WRITE_CHARS) throw invalid("Input too large");
}
