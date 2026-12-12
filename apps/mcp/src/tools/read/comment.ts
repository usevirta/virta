import { BoardId } from "@virta/schema";
import { comments, commentThreads as threads, type Db } from "@virta/schema/db";
import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { defineTool, type ToolRegistry } from "../registry";
import {
  assertRead,
  CursorInput,
  encodeCursor,
  found,
  jsonResult,
  limitInput,
  paging,
  ProjectIdInput,
} from "./common";

type Thread = typeof threads.$inferSelect;

// Fetch a bounded preview per thread in one query. A preview cursor continues in comment.get.
async function withMessages(db: Db, items: Thread[], limit: number, after: string | null) {
  if (!items.length) return [];
  const [time, id] = after?.split("~") ?? [];
  const ranked = db
    .select({
      id: comments.id,
      threadId: comments.threadId,
      body: comments.body,
      authorId: comments.authorId,
      authorKind: comments.authorKind,
      editedAt: comments.editedAt,
      time: sql<string>`to_char(${comments.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`.as(
        "time",
      ),
      position:
        sql<number>`row_number() over (partition by ${comments.threadId} order by ${comments.createdAt},${comments.id})`.as(
          "position",
        ),
    })
    .from(comments)
    .where(
      and(
        inArray(
          comments.threadId,
          items.map((t) => t.id),
        ),
        isNull(comments.deletedAt),
        after
          ? sql`(${comments.createdAt},${comments.id}) > (${time}::timestamptz,${id}::uuid)`
          : undefined,
      ),
    )
    .as("messages");
  const rows = await db
    .select()
    .from(ranked)
    .where(sql`${ranked.position} <= ${limit + 1}`)
    .orderBy(ranked.position);
  return items.map((thread) => {
    const messages = rows.filter((m) => m.threadId === thread.id);
    const last = messages[limit - 1];
    return {
      ...thread,
      createdAt: thread.createdAt.toISOString(),
      resolvedAt: thread.resolvedAt?.toISOString() ?? null,
      comments: messages
        .slice(0, limit)
        .map(({ id, body, authorId, authorKind, time, editedAt }) => ({
          id,
          body,
          authorId,
          authorKind,
          createdAt: time,
          editedAt: editedAt?.toISOString() ?? null,
        })),
      nextCursor:
        messages.length > limit && last
          ? encodeCursor("messages", [thread.projectId, thread.id], last.time + "~" + last.id)
          : null,
    };
  });
}

export function registerCommentReads(registry: ToolRegistry, { db }: { db: Db }) {
  registry.register(
    defineTool({
      name: "comment.list",
      title: "List threads",
      description:
        "List anchored threads by id with their first five visible messages. Use each thread's nextCursor in comment.get.",
      permission: "read",
      annotations: { readOnlyHint: true },
      input: z.strictObject({
        projectId: ProjectIdInput,
        boardId: BoardId.optional(),
        status: z.enum(["open", "resolved"]).optional(),
        limit: limitInput(10, 25),
        cursor: CursorInput.optional(),
      }),
      handler: async ({ projectId, boardId, status, limit, cursor }, { session }) => {
        const page = paging("threads", [projectId, boardId, status], { limit, cursor });
        await assertRead(db, await session(projectId));
        const rows = await db
          .select()
          .from(threads)
          .where(
            and(
              eq(threads.projectId, projectId),
              boardId && eq(threads.boardId, boardId),
              status && eq(threads.status, status),
              page.after ? gt(threads.id, page.after) : undefined,
            ),
          )
          .orderBy(threads.id)
          .limit(limit + 1);
        const last = rows[limit - 1];
        return jsonResult({
          threads: await withMessages(db, rows.slice(0, limit), 5, null),
          nextCursor:
            rows.length > limit && last ? encodeCursor(page.list, page.scope, last.id) : null,
        });
      },
    }),
  );
  registry.register(
    defineTool({
      name: "comment.get",
      title: "Get thread",
      description: "Read a thread's anchor and visible messages in chronological order.",
      permission: "read",
      annotations: { readOnlyHint: true },
      input: z.strictObject({
        projectId: ProjectIdInput,
        threadId: z.uuid(),
        cursor: CursorInput.optional(),
        limit: limitInput(25, 100),
      }),
      handler: async ({ projectId, threadId, cursor, limit }, { session }) => {
        const page = paging("messages", [projectId, threadId], { cursor, limit });
        await assertRead(db, await session(projectId));
        const [thread] = await db
          .select()
          .from(threads)
          .where(and(eq(threads.projectId, projectId), eq(threads.id, threadId)));
        const [result] = await withMessages(db, [found(thread, "Thread")], limit, page.after);
        return jsonResult(found(result, "Thread"));
      },
    }),
  );
}
