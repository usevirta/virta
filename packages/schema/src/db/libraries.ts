import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  check,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { docCheckpoints, docs } from "./docs";
import { users, workspaces } from "./identity";
import { projects } from "./projects";

export const libraryScope = pgEnum("library_scope", ["workspace", "project"]);

export const libraries = pgTable(
  "libraries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    scope: libraryScope("scope").notNull(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    projectId: uuid("project_id").references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    // Tag prefix of the library's components (`acme` for `acme-button`); unique in its workspace.
    prefix: text("prefix"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // Informational only: a copy keeps no live link to its origin.
    copiedFromLibraryId: uuid("copied_from_library_id").references(
      (): AnyPgColumn => libraries.id,
      { onDelete: "set null" },
    ),
    copiedFromVersionId: uuid("copied_from_version_id").references(
      (): AnyPgColumn => libraryVersions.id,
      { onDelete: "set null" },
    ),
    docId: uuid("doc_id")
      .notNull()
      .references(() => docs.id),
  },
  (t) => [
    check(
      "libraries_scope_project_check",
      sql`(${t.scope} = 'project') = (${t.projectId} is not null)`,
    ),
    uniqueIndex("libraries_workspace_doc_key")
      .on(t.docId)
      .where(sql`${t.scope} = 'workspace'`),
    // Tags carry the prefix, so two libraries of a workspace never share one.
    uniqueIndex("libraries_workspace_prefix_key").on(t.workspaceId, t.prefix),
    index("libraries_workspace_id_idx").on(t.workspaceId),
    index("libraries_project_id_idx").on(t.projectId),
    index("libraries_copied_from_library_id_idx").on(t.copiedFromLibraryId),
    index("libraries_copied_from_version_id_idx").on(t.copiedFromVersionId),
  ],
);

export const libraryVersions = pgTable(
  "library_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    libraryId: uuid("library_id")
      .notNull()
      .references((): AnyPgColumn => libraries.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    changelog: text("changelog").notNull().default(""),
    publishedBy: uuid("published_by")
      .notNull()
      .references(() => users.id),
    publishedAt: timestamp("published_at", { withTimezone: true }).notNull().defaultNow(),
    docCheckpointId: uuid("doc_checkpoint_id")
      .notNull()
      .references(() => docCheckpoints.id),
  },
  (t) => [
    unique("library_versions_library_id_number_key").on(t.libraryId, t.number),
    index("library_versions_published_by_idx").on(t.publishedBy),
    index("library_versions_doc_checkpoint_id_idx").on(t.docCheckpointId),
  ],
);

// The component sources of a published version: each source subdocument is checkpointed with the
// library document, so a version holds the templates, css and js as they were at publish time.
export const libraryVersionSources = pgTable(
  "library_version_sources",
  {
    versionId: uuid("version_id")
      .notNull()
      .references(() => libraryVersions.id, { onDelete: "cascade" }),
    componentId: text("component_id").notNull(),
    docCheckpointId: uuid("doc_checkpoint_id")
      .notNull()
      .references(() => docCheckpoints.id),
  },
  (t) => [
    primaryKey({ columns: [t.versionId, t.componentId] }),
    index("library_version_sources_doc_checkpoint_id_idx").on(t.docCheckpointId),
  ],
);

// pinnedVersionId null means the project follows the latest published version.
export const projectLibraryLinks = pgTable(
  "project_library_links",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    libraryId: uuid("library_id")
      .notNull()
      .references(() => libraries.id, { onDelete: "cascade" }),
    pinnedVersionId: uuid("pinned_version_id").references(() => libraryVersions.id, {
      onDelete: "set null",
    }),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.libraryId] }),
    index("project_library_links_library_id_idx").on(t.libraryId),
    index("project_library_links_pinned_version_id_idx").on(t.pinnedVersionId),
  ],
);

// Per-component pins of a link (07 · Global library, M5-12): a component with a pin is read at that
// version, every other one at the link's version. Accepting one component's update moves its pin;
// accepting all moves the link's version and drops these pins.
export const projectLibraryComponentPins = pgTable(
  "project_library_component_pins",
  {
    projectId: uuid("project_id").notNull(),
    libraryId: uuid("library_id").notNull(),
    componentId: text("component_id").notNull(),
    versionId: uuid("version_id")
      .notNull()
      .references(() => libraryVersions.id, { onDelete: "cascade" }),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.libraryId, t.componentId] }),
    foreignKey({
      name: "project_library_component_pins_link_fk",
      columns: [t.projectId, t.libraryId],
      foreignColumns: [projectLibraryLinks.projectId, projectLibraryLinks.libraryId],
    }).onDelete("cascade"),
    index("project_library_component_pins_version_id_idx").on(t.versionId),
  ],
);
