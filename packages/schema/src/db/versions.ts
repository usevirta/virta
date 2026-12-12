import { index, pgEnum, pgTable, primaryKey, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { docCheckpoints } from "./docs";
import { users } from "./identity";
import { projects } from "./projects";

export const projectVersionKind = pgEnum("project_version_kind", ["auto", "named"]);

export const projectVersions = pgTable(
  "project_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    // Restrict: checkpoint compaction must not drop a checkpoint a version points to.
    checkpointId: uuid("checkpoint_id")
      .notNull()
      .references(() => docCheckpoints.id),
    kind: projectVersionKind("kind").notNull(),
    name: text("name"),
    description: text("description"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("project_versions_project_id_created_at_idx").on(t.projectId, t.createdAt),
    index("project_versions_checkpoint_id_idx").on(t.checkpointId),
    index("project_versions_created_by_idx").on(t.createdBy),
  ],
);

export const projectVersionSources = pgTable(
  "project_version_sources",
  {
    versionId: uuid("version_id")
      .notNull()
      .references(() => projectVersions.id, { onDelete: "cascade" }),
    docId: uuid("doc_id").notNull(),
    checkpointId: uuid("checkpoint_id")
      .notNull()
      .references(() => docCheckpoints.id),
  },
  (t) => [
    primaryKey({ columns: [t.versionId, t.docId] }),
    index("project_version_sources_checkpoint_id_idx").on(t.checkpointId),
  ],
);
