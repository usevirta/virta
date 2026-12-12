import { bigserial, index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { actorKind } from "./docs";

// Append-only. workspaceId and actorId have no foreign keys so history outlives deleted
// workspaces and users; actorId is a user id, or for agents the agent session id (the API
// token or OAuth grant id for actions outside a session), and null for system actions.
export const auditLog = pgTable(
  "audit_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    actorId: uuid("actor_id"),
    actorKind: actorKind("actor_kind").notNull(),
    action: text("action").notNull(),
    target: text("target"),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("audit_log_workspace_id_created_at_idx").on(t.workspaceId, t.createdAt),
    index("audit_log_workspace_id_action_idx").on(t.workspaceId, t.action),
  ],
);
