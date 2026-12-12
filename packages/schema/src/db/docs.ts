import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { bytea } from "./types";

export const docKind = pgEnum("doc_kind", ["project", "library", "page", "component"]);
export const actorKind = pgEnum("actor_kind", ["user", "agent"]);

// ownerId points at the project (kind=project, page, component) or the library (kind=library).
// It is polymorphic, so it has no foreign key: the owner delete path removes the docs explicitly.
// parentDocId links a page or component subdocument to its parent document.
export const docs = pgTable(
  "docs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: docKind("kind").notNull(),
    ownerId: uuid("owner_id").notNull(),
    parentDocId: uuid("parent_doc_id").references((): AnyPgColumn => docs.id, {
      onDelete: "cascade",
    }),
    schemaVersion: integer("schema_version").notNull().default(1),
  },
  (t) => [
    index("docs_owner_id_kind_idx").on(t.ownerId, t.kind),
    index("docs_parent_doc_id_idx").on(t.parentDocId),
    uniqueIndex("docs_root_owner_key")
      .on(t.ownerId, t.kind)
      .where(sql`${t.kind} in ('project', 'library')`),
  ],
);

// actorId is a user id, or the agent session id for agents, so it has no foreign key.
export const docUpdates = pgTable(
  "doc_updates",
  {
    id: bigserial("id", { mode: "bigint" }).primaryKey(),
    docId: uuid("doc_id")
      .notNull()
      .references(() => docs.id, { onDelete: "cascade" }),
    update: bytea("update").notNull(),
    actorId: uuid("actor_id"),
    actorKind: actorKind("actor_kind").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("doc_updates_doc_id_id_idx").on(t.docId, t.id)],
);

export const docCheckpoints = pgTable(
  "doc_checkpoints",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    docId: uuid("doc_id")
      .notNull()
      .references(() => docs.id, { onDelete: "cascade" }),
    state: bytea("state").notNull(),
    uptoUpdateId: bigint("upto_update_id", { mode: "bigint" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("doc_checkpoints_doc_id_upto_update_id_idx").on(t.docId, t.uptoUpdateId)],
);

/** One current private preview per frame. The root and source are also invalidation keys. */
export const frameThumbnails = pgTable(
  "frame_thumbnails",
  {
    rootDocId: uuid("root_doc_id")
      .notNull()
      .references(() => docs.id, { onDelete: "cascade" }),
    frameId: text("frame_id").notNull(),
    sourceDocId: uuid("source_doc_id")
      .notNull()
      .references(() => docs.id, { onDelete: "cascade" }),
    objectKey: text("object_key"),
    renderError: text("render_error"),
    failedAt: timestamp("failed_at", { withTimezone: true }),
    failureCount: integer("failure_count").notNull().default(0),
    componentDocIds: uuid("component_doc_ids").array().notNull().default([]),
  },
  (t) => [
    primaryKey({ columns: [t.rootDocId, t.frameId] }),
    index("frame_thumbnails_object_idx").on(t.objectKey),
    index("frame_thumbnails_components_idx").using("gin", t.componentDocIds),
    index("frame_thumbnails_source_idx").on(t.sourceDocId),
  ],
);
