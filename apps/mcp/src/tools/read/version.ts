import { agentInputs } from "@virta/schema";
import { listProjectVersions, type Db } from "@virta/schema/db";
import { z } from "zod";
import { workspaceApi, type AgentApi } from "../../lib/agent-api";
import { defineTool, type ToolRegistry } from "../registry";
import {
  assertRead,
  CursorInput,
  encodeCursor,
  jsonResult,
  limitInput,
  paging,
  ProjectIdInput,
} from "./common";

export function registerVersionReads(registry: ToolRegistry, deps: AgentApi & { db: Db }) {
  const { db } = deps;
  for (const [name, title, description, permission] of [
    [
      "version.get",
      "Preview a version",
      "Compare saved pages and components with the live project.",
      "read",
    ],
    [
      "lock.list",
      "List project locks",
      "Show source documents, holders and acquisition times.",
      "read",
    ],
    [
      "version.restoreStatus",
      "Check restore status",
      "Check a restore by request ID, even after the project session ends.",
      "write",
    ],
  ] as const) {
    registry.register(
      defineTool({
        name,
        title,
        description,
        permission,
        annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
        input: agentInputs[name],
        handler: async (input, ctx) => jsonResult(await workspaceApi(deps, ctx, name, input)),
      }),
    );
  }

  registry.register(
    defineTool({
      name: "version.list",
      title: "List project versions",
      description: "List named and automatic project versions, newest first.",
      permission: "read",
      annotations: { readOnlyHint: true },
      input: z.strictObject({
        projectId: ProjectIdInput,
        kind: z.enum(["auto", "named"]).optional(),
        cursor: CursorInput.optional(),
        limit: limitInput(50, 100),
      }),
      handler: async ({ projectId, kind, cursor, limit }, { session }) => {
        const page = paging("versions", [projectId, kind], { cursor, limit });
        await assertRead(db, await session(projectId));
        const [time, id] = page.after?.split("~") ?? [];
        const result = await listProjectVersions(db, projectId, {
          kind,
          limit,
          cursor: time && id ? { time, id } : undefined,
        });
        return jsonResult({
          versions: result.items.map(({ id, kind, name, description, author, time }) => ({
            id,
            kind,
            name,
            description,
            author,
            createdAt: time,
          })),
          nextCursor: result.nextCursor && encodeCursor(page.list, page.scope, result.nextCursor),
        });
      },
    }),
  );
}
