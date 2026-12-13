import {
  boolean,
  index,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { GUEST_PERMISSIONS, PROJECT_OVERRIDE_ROLES } from "../permissions";
import { users, workspaces } from "./identity";

export const guestPermission = pgEnum("guest_permission", GUEST_PERMISSIONS);
export const projectOverrideRole = pgEnum("project_override_role", PROJECT_OVERRIDE_ROLES);
export const shareLinkPermission = pgEnum("share_link_permission", ["view", "comment"]);

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
  },
  (t) => [
    unique("projects_workspace_id_slug_key").on(t.workspaceId, t.slug),
    index("projects_created_by_idx").on(t.createdBy),
  ],
);

export const projectGuests = pgTable(
  "project_guests",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    permission: guestPermission("permission").notNull(),
    invitedBy: uuid("invited_by")
      .notNull()
      .references(() => users.id),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.userId] }),
    index("project_guests_user_id_idx").on(t.userId),
    index("project_guests_invited_by_idx").on(t.invitedBy),
  ],
);

// Only restricts a workspace member on one project; raising access is done by inviting a guest.
export const projectMembersOverride = pgTable(
  "project_members_override",
  {
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    role: projectOverrideRole("role").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.userId] }),
    index("project_members_override_user_id_idx").on(t.userId),
  ],
);

export const shareLinks = pgTable(
  "share_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    permission: shareLinkPermission("permission").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    allowAnonymous: boolean("allow_anonymous").notNull().default(false),
    prototypeBoard: text("prototype_board"),
    prototypeFrame: text("prototype_frame"),
    passwordHash: text("password_hash"),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    index("share_links_project_id_idx").on(t.projectId),
    index("share_links_created_by_idx").on(t.createdBy),
  ],
);

export const projectUserState = pgTable(
  "project_user_state",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    starred: boolean("starred").notNull().default(false),
    lastOpenedAt: timestamp("last_opened_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.projectId] }),
    index("project_user_state_project_idx").on(t.projectId),
  ],
);
