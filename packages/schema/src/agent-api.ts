import { z } from "zod";
import { AUDIT_ACTIONS } from "./audit";
import { ImportOriginAllowlist } from "./doc/imports";
import { libraryInputs, libraryOutputs } from "./library-agent";
import { MCP_SCOPES } from "./mcp-scopes";
import { WORKSPACE_ROLES } from "./permissions";

const role = z.enum(WORKSPACE_ROLES);
const page = z.strictObject({
  cursor: z.uuid().optional(),
  limit: z.int().min(1).max(100).default(50),
});
const empty = z.strictObject({});
export const agentInputs = {
  ...libraryInputs,
  "session.whoami": empty,
  "workspace.get": empty,
  "member.list": page,
  "audit.list": page.extend({
    cursor: z.string().min(1).max(128).optional(),
    action: z.enum(AUDIT_ACTIONS).optional(),
    actorId: z.uuid().optional(),
  }),
};
export const agentOutputs = {
  ...libraryOutputs,
  "session.whoami": z.strictObject({
    userId: z.uuid(),
    workspaceId: z.uuid(),
    role,
    scopes: z.array(z.enum(MCP_SCOPES)),
    credentialKind: z.enum(["api_token", "oauth"]),
    clientName: z.string(),
  }),
  "workspace.get": z.strictObject({
    id: z.uuid(),
    name: z.string(),
    slug: z.string(),
    role,
    importOrigins: ImportOriginAllowlist,
    limits: z.strictObject({ importOrigins: z.int() }),
  }),
  "member.list": z.strictObject({
    members: z.array(
      z.strictObject({ userId: z.uuid(), name: z.string(), email: z.string(), role }),
    ),
    nextCursor: z.uuid().nullable(),
  }),
  "audit.list": z.strictObject({
    entries: z.array(
      z.strictObject({
        id: z.int(),
        workspaceId: z.uuid(),
        actorId: z.uuid().nullable(),
        actorKind: z.enum(["agent", "user"]),
        action: z.string(),
        target: z.string().nullable(),
        meta: z.record(z.string(), z.unknown()),
        createdAt: z.iso.datetime(),
      }),
    ),
    nextCursor: z.string().nullable(),
  }),
};
