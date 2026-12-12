import { boolean, index, jsonb, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users } from "./identity";
import { projects } from "./projects";
import { bytea } from "./types";
import { projectVersions } from "./versions";

export const gitProvider = pgEnum("git_provider", ["github", "gitlab", "gitea"]);
export const exportProfile = pgEnum("export_profile", ["static", "vite", "agent"]);
export const exportTarget = pgEnum("export_target", ["download", "git"]);
export const exportJobStatus = pgEnum("export_job_status", [
  "queued",
  "running",
  "succeeded",
  "failed",
]);

export const gitConnections = pgTable(
  "git_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    provider: gitProvider("provider").notNull(),
    repo: text("repo").notNull(),
    branch: text("branch").notNull(),
    pathPrefix: text("path_prefix").notNull().default(""),
    autoSync: boolean("auto_sync").notNull().default(false),
    lastSyncedSha: text("last_synced_sha"),
    exportProfile: exportProfile("export_profile").notNull(),
    // Provider-side reference, for example a GitHub App installation id. Not a secret.
    installationRef: text("installation_ref"),
    // Access token ciphertext. Encryption and decryption happen in the application, never in SQL.
    credentialsEncrypted: bytea("credentials_encrypted"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
  },
  (t) => [
    index("git_connections_project_id_idx").on(t.projectId),
    index("git_connections_created_by_idx").on(t.createdBy),
  ],
);

export const exportJobs = pgTable(
  "export_jobs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    profile: exportProfile("profile").notNull(),
    target: exportTarget("target").notNull(),
    // Kept as history when a thinned auto version is removed.
    versionId: uuid("version_id").references(() => projectVersions.id, { onDelete: "set null" }),
    status: exportJobStatus("status").notNull().default("queued"),
    gitSync: jsonb("git_sync").$type<{
      connectionId: string;
      repo: string;
      branch: string;
      pathPrefix: string;
      actorId: string;
      message: string;
      pullRequest: boolean;
      automatic?: boolean;
      dispatchAfter?: number;
      sha?: string;
      number?: number;
    }>(),
    resultRef: text("result_ref"),
    log: text("log").notNull().default(""),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("export_jobs_project_id_created_at_idx").on(t.projectId, t.createdAt),
    index("export_jobs_version_id_idx").on(t.versionId),
  ],
);

// Frames, exports and asset references share the same pinned build outputs.
export const gitImports = pgTable(
  "git_imports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    source: jsonb("source").notNull(),
    installationRef: text("installation_ref"),
    disconnected: boolean("disconnected").notNull().default(false),
    // The last successful source stays live while a ref or entry change builds.
    publishedSource: jsonb("published_source"),
    importId: text("import_id").notNull(),
    esmId: text("esm_id").notNull(),
    cssId: text("css_id").notNull(),
    runId: uuid("run_id").notNull(),
    status: exportJobStatus("status").notNull().default("queued"),
    log: text("log").notNull().default(""),
    commit: text("commit"),
    esmAssetId: uuid("esm_asset_id"),
    cssAssetId: uuid("css_asset_id"),
  },
  (t) => [index("git_imports_project_idx").on(t.projectId)],
);
