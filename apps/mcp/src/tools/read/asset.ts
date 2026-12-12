import { AssetId } from "@virta/schema";
import { assetAliases, assets, type Db } from "@virta/schema/db";
import { and, eq, gt, inArray, ne, or } from "drizzle-orm";
import { z } from "zod";
import { agentApi, type AgentApi } from "../../lib/agent-api";
import { defineTool, type ToolRegistry } from "../registry";
import {
  capped,
  assertRead,
  CursorInput,
  encodeCursor,
  found,
  jsonResult,
  limitInput,
  paging,
  ProjectIdInput,
} from "./common";
import type { AgentSession } from "../../session/agent-session";
const MAX_ALIASES = 2000;
const fields = {
  id: assets.id,
  kind: assets.kind,
  name: assets.name,
  mime: assets.mime,
  size: assets.size,
  status: assets.status,
  width: assets.width,
  height: assets.height,
  sha256: assets.sha256,
};
export function registerAssetReads(registry: ToolRegistry, deps: AgentApi & { db: Db }) {
  const { db } = deps;
  const { post } = agentApi(deps, "agent-uploads");
  async function metadata<T extends { id: string }>(
    agent: AgentSession,
    signal: AbortSignal,
    items: T[],
  ) {
    if (!items.length) return { assets: [], truncated: false };
    const ids = items.map((row) => row.id);
    const signed = await post(
      agent,
      signal,
      "urls",
      { ids },
      z.object({
        limits: z.object({ maxBytes: z.record(z.string(), z.number()) }),
        ids: z.record(
          z.string(),
          z.union([
            z.object({ url: z.url(), expiresAt: z.iso.datetime() }),
            z.object({ url: z.never().optional(), expiresAt: z.never().optional() }),
          ]),
        ),
      }),
    );
    const { items: aliases, truncated } = capped(
      await db
        .select({ id: assetAliases.assetId, alias: assetAliases.alias })
        .from(assetAliases)
        .where(and(eq(assetAliases.projectId, agent.projectId), inArray(assetAliases.assetId, ids)))
        .orderBy(assetAliases.alias)
        .limit(MAX_ALIASES + 1),
      MAX_ALIASES,
    );
    return {
      truncated,
      limits: signed.limits,
      assets: items.map((row) => ({
        ...row,
        aliases: aliases.filter((alias) => alias.id === row.id).map((alias) => alias.alias),
        ...signed.ids[row.id],
      })),
    };
  }
  registry.register(
    defineTool({
      name: "asset.list",
      title: "List assets",
      description:
        "List aliases, temporary URLs and asset metadata in the session project, ordered by id. The truncated flag indicates more than 2000 aliases on this page.",
      permission: "read",
      annotations: { readOnlyHint: true },
      input: z.strictObject({
        projectId: ProjectIdInput,
        cursor: CursorInput.optional(),
        limit: limitInput(50, 200),
      }),
      handler: async ({ projectId, cursor, limit }, { session, signal }) => {
        const page = paging("assets", [projectId], { cursor, limit });
        const agent = await session(projectId);
        await assertRead(db, agent);
        const rows = await db
          .select(fields)
          .from(assets)
          .where(
            and(
              eq(assets.projectId, projectId),
              eq(assets.workspaceId, agent.workspaceId),
              ne(assets.status, "rejected"),
              page.after ? gt(assets.id, page.after) : undefined,
            ),
          )
          .orderBy(assets.id)
          .limit(limit + 1);
        const items = rows.slice(0, limit);
        const pageData = await metadata(agent, signal, items);
        return jsonResult({
          assets: pageData.assets,
          truncated: pageData.truncated,
          nextCursor:
            rows.length > limit ? encodeCursor("assets", [projectId], items[limit - 1]!.id) : null,
        });
      },
    }),
  );
  registry.register(
    defineTool({
      name: "asset.get",
      title: "Get asset metadata",
      description:
        "Get upload limits, status, aliases and a temporary URL when the project asset is ready.",
      permission: "read",
      annotations: { readOnlyHint: true },
      input: z.strictObject({ projectId: ProjectIdInput, assetId: AssetId }),
      handler: async ({ projectId, assetId }, { session, signal }) => {
        const agent = await session(projectId);
        await assertRead(db, agent);
        const [asset] = await db
          .select(fields)
          .from(assets)
          .where(
            and(
              eq(assets.id, assetId),
              or(ne(assets.status, "rejected"), eq(assets.createdBy, agent.actor.userId)),
              eq(assets.projectId, projectId),
              eq(assets.workspaceId, agent.workspaceId),
            ),
          );
        const {
          assets: [result],
          limits,
          truncated,
        } = await metadata(agent, signal, [found(asset, "Asset")]);
        return jsonResult({ ...found(result, "Asset"), truncated, limits });
      },
    }),
  );
}
