import { Inject, Injectable, Logger } from "@nestjs/common";
import { nextDigest } from "@virta/schema/comment-settings";
import {
  commentMail,
  comments,
  notifications,
  users,
  projectGuests,
  workspaceMembers,
  type Db,
} from "@virta/schema/db";
import { deliverCommentMail } from "@virta/schema/mail";
import { and, eq, inArray, ne, or, sql } from "drizzle-orm";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { MailerService } from "../mail/mailer.service";
import { NotificationsService, toNotification } from "../notifications/notifications.service";
import type { Tx } from "../workspaces/access";
type Activity = {
  userId: string;
  email: boolean;
  notification: typeof notifications.$inferSelect | null;
};
@Injectable()
export class CommentNotifications {
  private readonly logger = new Logger(CommentNotifications.name);
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
    @Inject(MailerService) private readonly mailer: MailerService,
  ) {}
  async record(
    tx: Tx,
    input: {
      project: { id: string; name: string; workspaceId: string };
      threadId: string;
      commentId: string;
      authorId: string;
      mentions: string[];
      edit?: boolean;
    },
  ): Promise<Activity[]> {
    const { project, threadId, commentId, authorId } = input;
    const recipients = await tx
      .select({ id: users.id, settings: users.commentSettings })
      .from(users)
      .where(
        and(
          ne(users.id, authorId),
          input.edit ? inArray(users.id, input.mentions) : undefined,
          or(
            inArray(
              users.id,
              tx
                .select({ id: workspaceMembers.userId })
                .from(workspaceMembers)
                .where(eq(workspaceMembers.workspaceId, project.workspaceId)),
            ),
            inArray(
              users.id,
              tx
                .select({ id: projectGuests.userId })
                .from(projectGuests)
                .where(eq(projectGuests.projectId, project.id)),
            ),
          ),
        ),
      )
      .orderBy(users.id)
      .for("share");
    const participants = new Set(
      (
        await tx
          .selectDistinct({ id: comments.authorId })
          .from(comments)
          .where(eq(comments.threadId, threadId))
      ).map((row) => row.id),
    );
    const inApp: (typeof notifications.$inferInsert)[] = [];
    const outbox: (typeof commentMail.$inferInsert)[] = [];
    const immediate = new Set<string>();
    const mentioned = new Set(input.mentions);
    const now = new Date();
    for (const { id, settings } of recipients) {
      const kind = mentioned.has(id) ? "mention" : participants.has(id) ? "reply" : "digest";
      const channel =
        kind === "mention"
          ? { app: settings.mentionApp, email: settings.mentionEmail }
          : { app: settings.replyApp, email: settings.replyEmail };
      if (kind !== "digest" && channel.app) {
        inApp.push({
          userId: id,
          kind: `comment.${kind}`,
          payload: {
            projectId: project.id,
            projectName: project.name,
            threadId,
            commentId,
            authorId,
          },
        });
      }
      const dueAt = kind === "digest" ? nextDigest(settings, now) : channel.email ? now : null;
      if (dueAt) outbox.push({ userId: id, commentId, kind, dueAt });
      if (kind !== "digest" && channel.email) immediate.add(id);
    }
    const rows = inApp.length ? await tx.insert(notifications).values(inApp).returning() : [];
    for (let offset = 0; offset < outbox.length; offset += 1000) {
      await tx
        .insert(commentMail)
        .values(outbox.slice(offset, offset + 1000))
        .onConflictDoUpdate({
          target: [commentMail.userId, commentMail.commentId],
          set: { kind: sql`excluded.kind`, dueAt: sql`excluded.due_at` },
        });
    }
    const pushes = new Map(rows.map((row) => [row.userId, row]));
    const deliveries = [...new Set([...immediate, ...pushes.keys()])].map((userId) => ({
      userId,
      email: immediate.has(userId),
      notification: pushes.get(userId) ?? null,
    }));
    return deliveries;
  }
  async deliver(commentId: string, deliveries: Activity[]) {
    for (const { userId, email, notification } of deliveries) {
      if (notification) await this.notifications.pushCreated(userId, toNotification(notification));
      if (email)
        try {
          await deliverCommentMail(
            this.db,
            userId,
            this.config.WEB_URL,
            (mail) => this.mailer.send(mail),
            commentId,
          );
        } catch (error) {
          this.logger.warn(`Comment email pending retry: ${String(error)}`);
        }
    }
  }
}
