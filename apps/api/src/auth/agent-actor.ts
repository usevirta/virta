import { can } from "@virta/schema";
import { findLiveAgentSession } from "@virta/schema/agent-sessions";
import { ForbiddenError } from "@virta/schema/errors";
import type { Db } from "@virta/schema/db";

export async function agentActor(
  db: Pick<Db, "select">,
  id: string,
  header: unknown,
  scope: "read" | "write" | "comment",
) {
  if (typeof header !== "string" || !/^Bearer [A-Za-z0-9_-]{43}$/.test(header))
    throw new ForbiddenError();
  const live = await findLiveAgentSession(db, id, { secret: header.slice(7) });
  if (
    !live ||
    !live.scopes.includes(scope) ||
    !can(
      live.projectRole,
      scope === "write" ? "editProject" : scope === "comment" ? "comment" : "view",
    )
  )
    throw new ForbiddenError();
  return live;
}
