import {
  bigint,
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

export const assets = pgTable(
  "assets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    // Scope hints only: an asset outlives its first uploader's project or library
    // because dedup shares one row per hash; lifetime is workspace + reference GC (09).
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
    libraryId: uuid("library_id").references(() => libraries.id, { onDelete: "set null" }),
    kind: assetKind("kind").notNull(),
    name: text("name").notNull(),
    mime: text("mime").notNull(),
    size: bigint("size", { mode: "number" }).notNull(),
    sha256: text("sha256").notNull(),
    storageKey: text("storage_key").notNull(),
    width: integer("width"),
    height: integer("height"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Uploads are deduplicated by content hash inside a workspace (09).
    uniqueIndex("assets_workspace_id_sha256_key").on(t.workspaceId, t.sha256),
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
