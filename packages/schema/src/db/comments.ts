import {
  index,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { actorKind } from "./docs";
import { users } from "./identity";
import { projects } from "./projects";
import type { Anchor } from "../doc/anchors";

export const commentThreadStatus = pgEnum("comment_thread_status", ["open", "resolved"]);

export const commentThreads = pgTable(
  "comment_threads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    // Board ids live in the collaborative document, so there is no foreign key.
    boardId: text("board_id").notNull(),
    anchor: jsonb("anchor").$type<Anchor>().notNull(),
    status: commentThreadStatus("status").notNull().default("open"),
    resolvedBy: uuid("resolved_by").references(() => users.id, { onDelete: "set null" }),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("comment_threads_project_id_board_id_idx").on(t.projectId, t.boardId),
    index("comment_threads_project_id_status_idx").on(t.projectId, t.status),
    index("comment_threads_created_by_idx").on(t.createdBy),
    index("comment_threads_resolved_by_idx").on(t.resolvedBy),
  ],
);

export const comments = pgTable(
  "comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => commentThreads.id, { onDelete: "cascade" }),
    // For agent comments the author is the user that owns the agent token.
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id),
    authorKind: actorKind("author_kind").notNull(),
    body: jsonb("body").notNull(),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (t) => [
    index("comments_thread_id_created_at_idx").on(t.threadId, t.createdAt),
    index("comments_author_id_idx").on(t.authorId),
  ],
);

export const commentMentions = pgTable(
  "comment_mentions",
  {
    commentId: uuid("comment_id")
      .notNull()
      .references(() => comments.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.commentId, t.userId] }),
    index("comment_mentions_user_id_idx").on(t.userId),
  ],
);

export const commentReactions = pgTable(
  "comment_reactions",
  {
    commentId: uuid("comment_id")
      .notNull()
      .references(() => comments.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    emoji: text("emoji").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.commentId, t.userId, t.emoji] }),
    index("comment_reactions_user_id_idx").on(t.userId),
  ],
);

export const commentReads = pgTable(
  "comment_reads",
  {
    threadId: uuid("thread_id")
      .notNull()
      .references(() => commentThreads.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    lastReadAt: timestamp("last_read_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.threadId, t.userId] }),
    index("comment_reads_user_id_idx").on(t.userId),
  ],
);

// Pending mail only. A successful send or an obsolete delivery removes its row.
export const commentMail = pgTable(
  "comment_mail",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    commentId: uuid("comment_id")
      .notNull()
      .references(() => comments.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: ["mention", "reply", "digest"] }).notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.commentId] }),
    index("comment_mail_due_idx").on(t.dueAt, t.userId),
  ],
);
