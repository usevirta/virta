import { and, eq, inArray, lte, sql } from "drizzle-orm";
import {
  commentMail as pending,
  comments,
  commentThreads,
  commentReads,
  commentMentions,
  projects,
  projectGuests,
  workspaceMembers,
  users,
  type Db,
} from "../db";
import { renderCommentMail, type MailThread } from "./comment-mail";
import type { OutgoingMail } from "./index";

/** Lock this account's pending rows until SMTP acknowledges them. A failed send rolls back. */
export async function deliverCommentMail(
  db: Db,
  userId: string,
  webUrl: string,
  send: (mail: OutgoingMail) => Promise<void>,
  commentId?: string,
) {
  if (!commentId) {
    const immediate = await db
      .select({ id: pending.commentId })
      .from(pending)
      .where(
        and(
          eq(pending.userId, userId),
          sql`${pending.kind} <> 'digest'`,
          lte(pending.dueAt, sql`now()`),
        ),
      );
    for (const row of immediate) await deliverCommentMail(db, userId, webUrl, send, row.id);
  }
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${userId}, 1))`);
    const rows = await tx
      .select({
        kind: pending.kind,
        commentId: comments.id,
        threadId: comments.threadId,
        projectId: projects.id,
        projectName: projects.name,
        email: users.email,
        locale: users.locale,
        settings: users.commentSettings,
        deleted: comments.deletedAt,
        mentioned: sql<boolean>`exists(select 1 from ${commentMentions} where ${commentMentions.commentId}=${comments.id} and ${commentMentions.userId}=${userId})`,
        unread: sql<boolean>`(${commentReads.lastReadAt} is null or ${commentReads.lastReadAt}<${comments.createdAt})`,
        access: sql<boolean>`(${workspaceMembers.userId} is not null or ${projectGuests.userId} is not null)`,
      })
      .from(pending)
      .innerJoin(users, eq(users.id, pending.userId))
      .innerJoin(comments, eq(comments.id, pending.commentId))
      .innerJoin(commentThreads, eq(commentThreads.id, comments.threadId))
      .innerJoin(projects, eq(projects.id, commentThreads.projectId))
      .leftJoin(
        commentReads,
        and(eq(commentReads.threadId, comments.threadId), eq(commentReads.userId, userId)),
      )
      .leftJoin(
        workspaceMembers,
        and(
          eq(workspaceMembers.workspaceId, projects.workspaceId),
          eq(workspaceMembers.userId, userId),
        ),
      )
      .leftJoin(
        projectGuests,
        and(eq(projectGuests.projectId, projects.id), eq(projectGuests.userId, userId)),
      )
      .where(
        and(
          eq(pending.userId, userId),
          lte(pending.dueAt, sql`now()`),
          commentId ? eq(pending.commentId, commentId) : eq(pending.kind, "digest"),
        ),
      )
      .orderBy(pending.dueAt, pending.commentId)
      .for("update", { of: pending });
    const digest = new Map<string, MailThread>();
    for (const row of rows) {
      if (!row.access || row.deleted || (row.kind === "mention" && !row.mentioned)) continue;
      const thread = {
        threadId: row.threadId,
        projectName: row.projectName,
        projectId: row.projectId,
        count: 1,
      };
      if (row.kind === "digest") {
        if (row.settings.digest === "off" || !row.unread) continue;
        const prior = digest.get(thread.threadId);
        if (prior) prior.count++;
        else digest.set(thread.threadId, thread);
      } else if (row.kind === "mention" ? row.settings.mentionEmail : row.settings.replyEmail) {
        await send(renderCommentMail(row.email, row.locale, webUrl, row.kind, [thread]));
      }
    }
    const recipient = rows[0];
    if (recipient && digest.size)
      await send(
        renderCommentMail(recipient.email, recipient.locale, webUrl, "digest", [
          ...digest.values(),
        ]),
      );
    if (rows.length)
      await tx.delete(pending).where(
        and(
          eq(pending.userId, userId),
          inArray(
            pending.commentId,
            rows.map((r) => r.commentId),
          ),
        ),
      );
  });
}
