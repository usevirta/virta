import { effectiveScopes, type McpScope } from "@virta/schema";
import { findLiveAgentSession } from "@virta/schema/agent-sessions";
import { ForbiddenError } from "@virta/schema/errors";
import type { Db } from "@virta/schema/db";

export async function sessionActor(db: Pick<Db, "select">, id: string, header: unknown) {
  if (typeof header !== "string" || !/^Bearer [A-Za-z0-9_-]{43}$/.test(header))
    throw new ForbiddenError();
  const live = await findLiveAgentSession(db, id, { secret: header.slice(7) });
  if (!live) throw new ForbiddenError();
  return live;
}
export async function agentActor(
  db: Pick<Db, "select">,
  id: string,
  header: unknown,
  scope: McpScope,
) {
  const live = await sessionActor(db, id, header);
  if (live.projectId === null || !effectiveScopes(live.scopes, live.projectRole).includes(scope))
    throw new ForbiddenError();
  return live;
}
