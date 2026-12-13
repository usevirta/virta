import {
  type AnyPgColumn,
  customType,
  foreignKey,
  unique,
  index,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { defaultCommentSettings, type CommentSettings } from "../comment-settings";
import { WORKSPACE_ROLES } from "../permissions";
import { assets } from "./assets";

const citext = customType<{ data: string }>({
  dataType() {
    return "citext";
  },
});

export const workspaceRole = pgEnum("workspace_role", WORKSPACE_ROLES);

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: citext("email").notNull().unique(),
  name: text("name").notNull(),
  avatarAssetId: uuid("avatar_asset_id").references((): AnyPgColumn => assets.id, {
    onDelete: "set null",
  }),
  locale: text("locale"),
  commentSettings: jsonb("comment_settings")
    .$type<CommentSettings>()
    .notNull()
    .default(defaultCommentSettings),
  /** Interface preferences (`UiPrefs`); null until the user changes one. Read with readUiPrefs. */
  uiPrefs: jsonb("ui_prefs").$type<unknown>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Stable OIDC account bindings. One subject per issuer may claim a given account. */
export const identities = pgTable(
  "identities",
  {
    issuer: text("issuer").notNull(),
    subject: text("subject").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.issuer, t.subject] }), unique().on(t.userId, t.issuer)],
);

export const workspaces = pgTable("workspaces", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /**
   * Workspace settings managed by its admins, read through `WorkspaceSettings` (a missing or invalid
   * value reads as its default): `importOrigins`, the import origin allowlist (`readImportAllowlist`).
   */
  settings: jsonb("settings").$type<unknown>().notNull().default({}),
});

export const workspaceMembers = pgTable(
  "workspace_members",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: workspaceRole("role").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.workspaceId, t.userId] }),
    index("workspace_members_user_id_idx").on(t.userId),
  ],
);

/** Membership is immediate. The invitation tracks acceptance of the emailed link. */
export const workspaceInvites = pgTable(
  "workspace_invites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id").notNull(),
    userId: uuid("user_id").notNull(),
    email: citext("email").notNull(),
    role: workspaceRole("role").notNull(),
    invitedBy: uuid("invited_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  },
  (t) => [
    unique().on(t.workspaceId, t.userId),
    foreignKey({
      columns: [t.workspaceId, t.userId],
      foreignColumns: [workspaceMembers.workspaceId, workspaceMembers.userId],
    }).onDelete("cascade"),
  ],
);
