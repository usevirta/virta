import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  check,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { users, workspaces } from "./identity";
import { libraries } from "./libraries";
import { projects } from "./projects";

export const assetKind = pgEnum("asset_kind", [
  "image",
  "font",
  "icon",
  "video",
  "file",
  "script",
  "style",
]);

/**
 * Whether an asset may be served. SVG uploads start `pending` until the worker has sanitized them
 * (09 · Types) and become `ready`, or `rejected` when they cannot be sanitized; other types are
 * `ready` on confirmation.
 */
export const assetStatus = pgEnum("asset_status", ["pending", "ready", "rejected"]);

export const assets = pgTable(
  "assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    // Scope hints only: rows of the same hash share one stored object, so an object outlives
    // the project or library of any single row; lifetime is workspace + reference GC (09).
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    libraryId: uuid("library_id").references(() => libraries.id, { onDelete: "set null" }),
    kind: assetKind("kind").notNull(),
    name: text("name").notNull(),
    mime: text("mime").notNull(),
    size: bigint("size", { mode: "number" }).notNull(),
    sha256: text("sha256").notNull(),
    storageKey: text("storage_key").notNull(),
    status: assetStatus("status").notNull().default("ready"),
    width: integer("width"),
    height: integer("height"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // The upload request this row confirms: unique, so retrying a confirmation returns this row.
    uploadId: uuid("upload_id")
      .unique()
      .references((): AnyPgColumn => assetUploads.id, { onDelete: "set null" }),
  },
  (t) => [
    // Stored objects are deduplicated by content hash inside a workspace (09): each upload gets
    // its own row (name, kind, project or library) pointing at the shared storage key.
    index("assets_workspace_id_sha256_idx").on(t.workspaceId, t.sha256),
    index("assets_project_id_idx").on(t.projectId),
    index("assets_library_id_idx").on(t.libraryId),
    index("assets_created_by_idx").on(t.createdBy),
  ],
);

export const assetAliases = pgTable(
  "asset_aliases",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    alias: text("alias").notNull(),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.alias] }),
    index("asset_aliases_asset_id_idx").on(t.assetId),
  ],
);

/**
 * One requested upload (09 · Storage), confirmed at most once. Either the browser PUTs the file to
 * `stagingKey` and the API verifies it before copying it to its content-addressed key, or
 * (`stagingKey` null) the caller may read an asset holding the same bytes and reuses them.
 */
export const assetUploads = pgTable(
  "asset_uploads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    libraryId: uuid("library_id").references(() => libraries.id, { onDelete: "cascade" }),
    kind: assetKind("kind").notNull(),
    name: text("name").notNull(),
    /** As declared by the client; the asset row gets the type detected from the bytes. */
    mime: text("mime").notNull(),
    size: bigint("size", { mode: "number" }).notNull(),
    sha256: text("sha256").notNull(),
    stagingKey: text("staging_key"),
    sourceAssetId: uuid("source_asset_id").references((): AnyPgColumn => assets.id, {
      onDelete: "set null",
    }),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("asset_uploads_owner_check", sql`(${t.projectId} is null) <> (${t.libraryId} is null)`),
    index("asset_uploads_workspace_id_idx").on(t.workspaceId),
    index("asset_uploads_project_id_idx").on(t.projectId),
    index("asset_uploads_library_id_idx").on(t.libraryId),
    index("asset_uploads_source_asset_id_idx").on(t.sourceAssetId),
    index("asset_uploads_created_by_idx").on(t.createdBy),
  ],
);

/**
 * Post-processing jobs an asset needs (outbox): written in the transaction that creates the asset,
 * marked dispatched once the queue accepted the job, so a crash in between loses no job.
 */
export const assetJobOutbox = pgTable(
  "asset_job_outbox",
  {
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "cascade" }),
    queue: text("queue").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.assetId, t.queue] }),
    index("asset_job_outbox_pending_idx")
      .on(t.createdAt)
      .where(sql`${t.dispatchedAt} is null`),
  ],
);

/** Workspace assets explicitly brought into a project by a version copy (including guest access). */
export const projectAssetReferences = pgTable(
  "project_asset_references",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    assetId: uuid("asset_id")
      .notNull()
      .references(() => assets.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.assetId] }),
    index("project_asset_references_asset_idx").on(t.assetId),
  ],
);
