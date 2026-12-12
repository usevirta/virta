import { Injectable, Inject, Logger } from "@nestjs/common";
import { can, mentionedUsers, projectDoc, type CommentBody } from "@virta/schema";
import {
  commentThreads as threads,
  projectGuests,
  workspaceMembers,
  users,
  comments,
  commentMentions as mentions,
  commentReads as reads,
  commentReactions as reactions,
  applyStoredDoc,
  loadDocState,
  type Db,
} from "@virta/schema/db";
import { ForbiddenError, NotFoundError, ValidationError } from "@virta/schema/errors";
import { publishProjectEvent, type ThreadChanged } from "@virta/schema/project-events";
import { getTableColumns, and, eq, desc, exists, inArray, isNull, sql } from "drizzle-orm";
import * as Y from "yjs";
import { AssetUrlsService } from "../assets/asset-urls.service";
import { RateLimiter } from "../auth/rate-limiter";
import { DB } from "../db/db.module";
import { ProjectsService } from "../projects/projects.service";
import { REDIS } from "../redis/redis.module";
import { currentShare } from "../share-links/share-context";
import { CommentNotifications } from "./comment-notifications";
import type { ThreadInput, ThreadRoute, CommentRoute, Filters } from "./contracts";
import type { Tx } from "../workspaces/access";
import type { Redis } from "ioredis";

@Injectable()
export class CommentsService {
  private readonly logger = new Logger(CommentsService.name);
  constructor(
    @Inject(CommentNotifications) private readonly activity: CommentNotifications,
    @Inject(AssetUrlsService) private readonly assets: AssetUrlsService,
    @Inject(DB) private readonly db: Db,
    @Inject(ProjectsService) private readonly projects: ProjectsService,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
  ) {}

  private async access(db: Pick<Db, "select">, projectId: string, userId: string, write: boolean) {
    const access = await this.projects.resolve(db, projectId, userId);
    if (!can(access.role, write ? "comment" : "view"))
      throw new ForbiddenError("Comment permission required");
    if (write) await this.limiter.hit({ key: `comment:${userId}`, limit: 120, windowSeconds: 60 });
    return access;
  }

  private async thread(db: Pick<Db, "select">, route: ThreadRoute, lock = false) {
    const query = db
      .select()
      .from(threads)
      .where(and(eq(threads.projectId, route.projectId), eq(threads.id, route.threadId)));
    const [row] = await (lock ? query.for("update") : query);
    if (!row) throw new NotFoundError("Thread not found");
    return row;
  }

  private async changed(projectId: string, threadId: string, action: ThreadChanged["action"]) {
    try {
      await publishProjectEvent(this.redis, {
        projectId,
        event: { type: "thread", threadId, action },
      });
    } catch (error) {
      this.logger.warn(`Publishing thread change failed: ${String(error)}`);
    }
  }

  async list(projectId: string, userId: string, filters: Filters) {
    const { rootDocId } = await this.access(this.db, projectId, userId, false);
    const frame = sql<string>`coalesce(${threads.anchor}->>'frameId', ${threads.anchor}->>'nodeId')`;
    let pageFrames: string[] | undefined;
    if (filters.pageId) {
      const stored = await loadDocState(this.db, rootDocId);
      const doc = new Y.Doc();
      try {
        if (stored) applyStoredDoc(doc, stored);
        pageFrames = Object.values(projectDoc(doc).boards.toJSON()).flatMap((board) =>
          Object.values(board.nodes)
            .filter((node) => "pageId" in node && node.pageId === filters.pageId)
            .map((node) => node.id),
        );
      } finally {
        doc.destroy();
      }
    }
    const live = and(eq(comments.threadId, threads.id), isNull(comments.deletedAt));
    const mentioned = exists(
      this.db
        .select({ id: comments.id })
        .from(comments)
        .innerJoin(mentions, eq(mentions.commentId, comments.id))
        .where(and(live, eq(mentions.userId, userId))),
    );
    const unread = exists(
      this.db
        .select({ id: comments.id })
        .from(comments)
        .where(
          and(
            live,
            sql`${comments.authorId} <> ${userId} and ${comments.createdAt} > coalesce((select ${reads.lastReadAt} from ${reads} where ${reads.threadId}=${threads.id} and ${reads.userId}=${userId}), '-infinity')`,
          ),
        ),
    );
    return this.db
      .select({
        ...getTableColumns(threads),
        creatorName: users.name,
        mentioned: sql<boolean>`${mentioned}`,
        participated: sql<boolean>`exists(select 1 from ${comments} where ${live} and ${comments.authorId} = ${userId})`,
        latest: sql`(select json_build_object(
          'body', ${comments.body}, 'at', ${comments.createdAt}, 'name', ${users.name},
          'names', (select json_object_agg(${mentions.userId}, ${users.name}) from ${mentions}
            join ${users} on ${users.id} = ${mentions.userId} where ${mentions.commentId} = ${comments.id})
        ) from ${comments} join ${users} on ${users.id} = ${comments.authorId}
          where ${live} order by ${comments.createdAt} desc, ${comments.id} desc limit 1)`,
        unread: sql<boolean>`${unread}`,
        count: sql<number>`(select count(*)::int from ${comments} where ${live})`,
        authorKind: sql<string>`(select ${comments.authorKind} from ${comments} where ${comments.threadId}=${threads.id} order by ${comments.createdAt}, ${comments.id} limit 1)`,
      })
      .from(threads)
      .innerJoin(users, eq(users.id, threads.createdBy))
      .where(
        and(
          eq(threads.projectId, projectId),
          filters.boardId && eq(threads.boardId, filters.boardId),
          filters.frameId && eq(frame, filters.frameId),
          pageFrames && inArray(frame, pageFrames),
          filters.status && eq(threads.status, filters.status),
          filters.mine ? eq(threads.createdBy, userId) : undefined,
          filters.mentions ? mentioned : undefined,
          filters.unread ? unread : undefined,
        ),
      )
      .orderBy(desc(threads.createdAt), desc(threads.id));
  }

  /** Only display names and IDs, scoped to this project. Never expose invitation or account details. */
  async people(projectId: string, userId: string) {
    const { role, project } = await this.access(this.db, projectId, userId, false);
    if (!can(role, "comment")) throw new ForbiddenError("Comment permission required");
    const fields = { id: users.id, name: users.name };
    return this.db
      .select(fields)
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(eq(workspaceMembers.workspaceId, project.workspaceId))
      .union(
        this.db
          .select(fields)
          .from(projectGuests)
          .innerJoin(users, eq(users.id, projectGuests.userId))
          .where(eq(projectGuests.projectId, projectId)),
      );
  }

  async get(route: ThreadRoute, userId: string) {
    await this.access(this.db, route.projectId, userId, false);
    const thread = await this.thread(this.db, route);
    const rows = await this.db
      .select({
        comment: comments,
        authorName: users.name,
        guest: sql<boolean>`${users.email} = 'share:' || ${users.id}::text`,
      })
      .from(comments)
      .innerJoin(users, eq(users.id, comments.authorId))
      .where(eq(comments.threadId, thread.id))
      .orderBy(comments.createdAt, comments.id);
    const all = await this.db
      .select({ reaction: reactions })
      .from(reactions)
      .innerJoin(comments, eq(comments.id, reactions.commentId))
      .where(and(eq(comments.threadId, thread.id), isNull(comments.deletedAt)));
    const participants = new Set(rows.map(({ comment }) => comment.authorId));
    for (const { comment } of rows)
      if (!comment.deletedAt) {
        for (const id of mentionedUsers(comment.body as CommentBody)) participants.add(id);
      }
    const people = await this.db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(inArray(users.id, [...participants]));
    return {
      people,
      ...thread,
      comments: rows.map(({ comment: row, authorName, guest }) => ({
        ...row,
        authorName,
        guest,
        body: row.deletedAt ? null : row.body,
        reactions: all.filter((r) => r.reaction.commentId === row.id).map((r) => r.reaction),
      })),
    };
  }

  private async validateBody(
    tx: Tx,
    project: { id: string; workspaceId: string },
    authorId: string,
    body: CommentBody,
  ) {
    for (const userId of mentionedUsers(body)) {
      try {
        await this.projects.memberRoleForProject(tx, project, userId);
      } catch (error) {
        if (!(error instanceof ForbiddenError)) throw error;
        throw new ValidationError([
          { path: ["body"], code: "invalid_mention", message: "Mention requires project access" },
        ]);
      }
    }
    const ids = [...new Set(body.nodes.flatMap((n) => (n.type === "image" ? [n.assetId] : [])))];
    for (const id of ids) {
      const asset = await this.assets.usableAsset(project, id, authorId, tx);
      if (asset?.status !== "ready" || !asset.mime.startsWith("image/"))
        throw new ValidationError([
          { path: ["body"], code: "invalid_asset", message: "Expected an accessible ready image" },
        ]);
    }
  }

  private async saveMentions(tx: Tx, commentId: string, body: CommentBody) {
    const values = mentionedUsers(body).map((userId) => ({ userId, commentId }));
    if (values.length) await tx.insert(mentions).values(values);
  }

  // Materialize the anonymous author only when a comment action needs a foreign key.
  private async ensureGuest(tx: Tx, userId: string) {
    const name = currentShare()?.guestName;
    if (name)
      await tx
        .insert(users)
        .values({ id: userId, email: "share:" + userId, name })
        .onConflictDoNothing();
  }

  async post(
    projectId: string,
    userId: string,
    input: ThreadInput | { threadId: string; body: CommentBody },
    authorKind: "user" | "agent" = "user",
  ) {
    const result = await this.db.transaction(async (tx) => {
      const { project } = await this.access(tx, projectId, userId, true);
      await this.validateBody(tx, project, userId, input.body);
      await this.ensureGuest(tx, userId);
      const thread =
        "anchor" in input
          ? (
              await tx
                .insert(threads)
                .values({
                  projectId,
                  boardId: input.anchor.boardId,
                  anchor: input.anchor,
                  createdBy: userId,
                })
                .returning()
            )[0]
          : await this.thread(tx, { projectId, threadId: input.threadId }, true);
      if (!thread) throw new Error("Missing inserted thread");
      const [comment] = await tx
        .insert(comments)
        .values({
          threadId: thread.id,
          body: input.body,
          authorId: userId,
          authorKind,
          createdAt: sql`clock_timestamp()`,
        })
        .returning();
      if (!comment) throw new Error("Missing inserted comment");
      await this.saveMentions(tx, comment.id, input.body);
      const deliveries = await this.activity.record(tx, {
        project,
        threadId: thread.id,
        commentId: comment.id,
        authorId: userId,
        mentions: mentionedUsers(input.body),
      });
      return { thread, comment, deliveries };
    });
    await this.changed(projectId, result.thread.id, "anchor" in input ? "created" : "replied");
    await this.activity.deliver(result.comment.id, result.deliveries);
    return { ...result.thread, comment: result.comment };
  }

  async status(route: ThreadRoute, userId: string, status: "open" | "resolved") {
    const row = await this.db.transaction(async (tx) => {
      await this.access(tx, route.projectId, userId, true);
      const thread = await this.thread(tx, route, true);
      if (thread.status === status) return thread;
      if (status === "resolved") await this.ensureGuest(tx, userId);
      return (
        await tx
          .update(threads)
          .set({
            status,
            resolvedBy: status === "resolved" ? userId : null,
            resolvedAt: status === "resolved" ? sql`now()` : null,
          })
          .where(eq(threads.id, thread.id))
          .returning()
      )[0];
    });
    await this.changed(
      route.projectId,
      route.threadId,
      status === "open" ? "reopened" : "resolved",
    );
    return row;
  }

  async read(route: ThreadRoute, userId: string) {
    await this.db.transaction(async (tx) => {
      await this.access(tx, route.projectId, userId, false);
      await this.thread(tx, route, true);
      if (currentShare()?.role === "guest-view") return;
      await this.ensureGuest(tx, userId);
      await tx
        .insert(reads)
        .values({ threadId: route.threadId, userId, lastReadAt: sql`clock_timestamp()` })
        .onConflictDoUpdate({
          target: [reads.threadId, reads.userId],
          set: { lastReadAt: sql`clock_timestamp()` },
        });
    });
  }

  async change(
    route: CommentRoute,
    userId: string,
    action:
      | { kind: "edit"; body: CommentBody }
      | { kind: "delete" }
      | { kind: "reaction"; emoji: string; add: boolean },
    actorKind: "user" | "agent" = "user",
  ) {
    const { deliveries, result } = await this.db.transaction(async (tx) => {
      const { project } = await this.access(tx, route.projectId, userId, true);
      await this.thread(tx, route, true);
      const [comment] = await tx
        .select()
        .from(comments)
        .where(
          and(
            eq(comments.id, route.commentId),
            eq(comments.threadId, route.threadId),
            isNull(comments.deletedAt),
          ),
        );
      if (!comment) throw new NotFoundError("Comment not found");
      if (action.kind === "reaction") {
        const key = { commentId: comment.id, userId, emoji: action.emoji };
        if (action.add) {
          await this.ensureGuest(tx, userId);
          await tx.insert(reactions).values(key).onConflictDoNothing();
        } else
          await tx
            .delete(reactions)
            .where(
              and(
                eq(reactions.commentId, key.commentId),
                eq(reactions.userId, userId),
                eq(reactions.emoji, key.emoji),
              ),
            );
        return {
          deliveries: [],
          result: {
            reactions: await tx.select().from(reactions).where(eq(reactions.commentId, comment.id)),
          },
        };
      }
      if (!ownsComment(comment, userId, actorKind))
        throw new ForbiddenError("Comment author required");
      const previous = await tx
        .delete(mentions)
        .where(eq(mentions.commentId, comment.id))
        .returning({ userId: mentions.userId });
      if (action.kind === "edit") {
        await this.validateBody(tx, project, userId, action.body);
        const [edited] = await tx
          .update(comments)
          .set({ body: action.body, editedAt: sql`now()` })
          .where(eq(comments.id, comment.id))
          .returning();
        await this.saveMentions(tx, comment.id, action.body);
        const added = mentionedUsers(action.body).filter(
          (id) => !previous.some((row) => row.userId === id),
        );
        return {
          result: edited,
          deliveries: added.length
            ? await this.activity.record(tx, {
                project,
                threadId: comment.threadId,
                commentId: comment.id,
                authorId: userId,
                mentions: added,
                edit: true,
              })
            : [],
        };
      } else {
        await tx
          .update(comments)
          .set({ deletedAt: sql`now()` })
          .where(eq(comments.id, comment.id));
      }
      return { result: { deleted: true }, deliveries: [] };
    });
    await this.changed(
      route.projectId,
      route.threadId,
      action.kind === "edit" ? "edited" : action.kind === "delete" ? "deleted" : "reaction",
    );
    await this.activity.deliver(route.commentId, deliveries);
    return result;
  }
}

export function ownsComment(
  comment: { authorId: string; authorKind: string },
  userId: string,
  actorKind: "agent" | "user",
) {
  return comment.authorId === userId && (actorKind === "user" || comment.authorKind === "agent");
}
