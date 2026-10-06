import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  index,
  integer,
  pgEnum,
  pgTable,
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

// actorId is a user id or an agent token id depending on actorKind, so it has no foreign key.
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
