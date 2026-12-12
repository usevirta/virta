import { listProjectVersions, type Db } from "@virta/schema/db";
import { z } from "zod";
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

export function registerVersionReads(registry: ToolRegistry, { db }: { db: Db }) {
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
