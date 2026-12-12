import { index, pgEnum, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { users, workspaces } from "./identity";
import { projects } from "./projects";

export const apiTokens = pgTable(
  "api_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    scopes: text("scopes").array().notNull().default([]),
    // Hash of the token; the plain token is shown once at creation and never stored.
    hash: text("hash").notNull().unique(),
    // Leading characters of the token: identify it in lists and select the row to compare.
    // Null only on rows older than prefixes, which therefore never verify.
    prefix: text("prefix"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    // Set when the owner revokes the token or leaves the workspace; the row stays for history.
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    index("api_tokens_user_id_idx").on(t.userId),
    index("api_tokens_workspace_id_idx").on(t.workspaceId),
    index("api_tokens_prefix_idx").on(t.prefix),
  ],
);

/**
 * An MCP client a user authorized in one workspace through OAuth (12 · MCP server). Its tokens
 * act for that user with the granted scopes, capped by the user's current role. Revoking the
 * grant (disconnecting the client, or leaving the workspace) invalidates every token at once.
 */
export const oauthGrants = pgTable(
  "oauth_grants",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    // The client's id: the URL of its metadata document, or an id from dynamic registration.
    clientId: text("client_id").notNull(),
    clientName: text("client_name").notNull(),
    scopes: text("scopes").array().notNull().default([]),
    // The protected resource (canonical MCP server URL) the tokens are issued for.
    resource: text("resource").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [
    index("oauth_grants_user_id_idx").on(t.userId),
    index("oauth_grants_workspace_id_idx").on(t.workspaceId),
  ],
);

export const oauthTokenKind = pgEnum("oauth_token_kind", ["access", "refresh"]);

/** Access and refresh tokens of a grant; only their SHA-256 is stored. */
export const oauthTokens = pgTable(
  "oauth_tokens",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    grantId: uuid("grant_id")
      .notNull()
      .references(() => oauthGrants.id, { onDelete: "cascade" }),
    kind: oauthTokenKind("kind").notNull(),
    hash: text("hash").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    // Refresh tokens are single use: set when exchanged. Presenting one again revokes the grant.
    usedAt: timestamp("used_at", { withTimezone: true }),
    // What this token was issued for, within the grant's scopes: a refresh may narrow an access
    // token. Verification intersects it with the grant and the user's current role.
    scopes: text("scopes").array().notNull().default([]),
  },
  (t) => [index("oauth_tokens_grant_id_idx").on(t.grantId)],
);

/**
 * MCP clients registered through Dynamic Client Registration (RFC 7591), for clients that do not
 * publish a metadata document. Public clients only; a registration unused for a while expires.
 */
export const oauthClients = pgTable("oauth_clients", {
  id: uuid("id").primaryKey().defaultRandom(),
  clientId: text("client_id").notNull().unique(),
  clientName: text("client_name").notNull(),
  redirectUris: text("redirect_uris").array().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  // Pushed forward whenever the client is used; past it the registration is gone.
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
});

export const agentSessions = pgTable(
  "agent_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tokenId: uuid("token_id")
      .notNull()
      .references(() => apiTokens.id, { onDelete: "cascade" }),
    projectId: uuid("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    clientName: text("client_name").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (t) => [
    index("agent_sessions_token_id_idx").on(t.tokenId),
    index("agent_sessions_project_id_started_at_idx").on(t.projectId, t.startedAt),
  ],
);
