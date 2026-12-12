import { AssetId } from "@virta/schema";
import { assets, type Db } from "@virta/schema/db";
import { and, eq } from "drizzle-orm";
import { found } from "../read/common";
import type { AgentSession } from "../../session/agent-session";
export async function readyAsset(
  db: Db,
  agent: AgentSession,
  id: string,
  kind: "style" | "script" | "font",
) {
  const [row] = await db
    .select({ assetId: assets.id, name: assets.name, sha256: assets.sha256 })
    .from(assets)
    .where(
      and(
        eq(assets.id, id),
        eq(assets.workspaceId, agent.workspaceId),
        agent.libraryId
          ? eq(assets.libraryId, agent.libraryId)
          : eq(assets.projectId, agent.projectId),
        eq(assets.kind, kind),
        eq(assets.status, "ready"),
      ),
    );
  return { ...found(row, "Ready asset"), assetId: AssetId.parse(id) };
}
