import { z } from "zod";
import { AUDIT_ACTIONS } from "./audit";
import { CommentBody } from "./comment-body";
import { CommentSettings, CommentSettingsPatch } from "./comment-settings";
import { VOTING_LIMIT } from "./doc/board";
import { BoardId, NodeId } from "./doc/ids";
import { ImportOriginAllowlist } from "./doc/imports";
import { libraryInputs, libraryOutputs } from "./library-agent";
import { SUPPORTED_LOCALES } from "./locales";
import { MCP_SCOPES } from "./mcp-scopes";
import { NotificationPage } from "./notifications";
import { WORKSPACE_ROLES } from "./permissions";
import { UiPrefs, UiPrefsPatch } from "./ui-prefs";

export const CreateLink = z.strictObject({
  permission: z.enum(["view", "comment"]),
  allowAnonymous: z.boolean().default(false),
  prototype: z.strictObject({ boardId: BoardId, frameId: NodeId.optional() }).optional(),
  password: z.string().min(8).max(128).optional(),
  days: z.union([z.literal(1), z.literal(7), z.literal(30)]).optional(),
});

const project = z.strictObject({ projectId: z.uuid() });
const locale = z.enum(SUPPORTED_LOCALES);
const preferences = z.strictObject({
  locale: locale.nullable(),
  uiPrefs: UiPrefs.nullable(),
  notifications: CommentSettings,
});
const role = z.enum(WORKSPACE_ROLES);
const page = z.strictObject({
  cursor: z.uuid().optional(),
  limit: z.int().min(1).max(100).default(50),
});
const empty = z.strictObject({});
export const agentInputs = {
  ...libraryInputs,
  "notification.list": z.strictObject({
    cursor: z.string().min(1).max(256).optional(),
    unread: z.boolean().optional(),
  }),
  "notification.read": z
    .strictObject({ id: z.uuid().optional(), all: z.literal(true).optional() })
    .refine((v) => !!v.id !== !!v.all),
  "preferences.get": empty,
  "preferences.update": z
    .strictObject({
      locale: locale.optional(),
      uiPrefs: UiPrefsPatch.optional(),
      notifications: CommentSettingsPatch.optional(),
    })
    .refine((v) => Object.keys(v).length > 0),
  "shareLink.list": project,
  "shareLink.create": CreateLink.extend(project.shape),
  "shareLink.revoke": project.extend({ linkId: z.uuid() }),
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
  "notification.list": NotificationPage,
  "notification.read": z.strictObject({ updated: z.int().nonnegative() }),
  "preferences.get": preferences,
  "preferences.update": preferences,
  "shareLink.list": z.strictObject({
    links: z.array(
      z.strictObject({
        id: z.uuid(),
        permission: CreateLink.shape.permission,
        allowAnonymous: z.boolean(),
        prototype: z.boolean(),
        protected: z.boolean(),
        expiresAt: z.iso.datetime().nullable(),
      }),
    ),
  }),
  "shareLink.create": z.strictObject({ url: z.url(), warning: z.string().optional() }),
  "shareLink.revoke": z.strictObject({ revoked: z.literal(true) }),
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

const thread = z.strictObject({ threadId: z.uuid() });
const message = thread.extend({ commentId: z.uuid() });
export const commentActions = {
  "comment.people": empty,
  "comment.markRead": thread,
  "comment.reopen": thread,
  "comment.update": message
    .extend({ body: CommentBody.optional(), delete: z.literal(true).optional() })
    .refine((v) => !!v.body !== !!v.delete),
  "comment.react": message.extend({ emoji: z.emoji().min(1).max(32), on: z.boolean() }),
};
export const workshopVote = z
  .strictObject({
    boardId: BoardId,
    sectionId: NodeId.optional(),
    selectedIds: z.array(NodeId).optional(),
    votesPerUser: z.int().min(VOTING_LIMIT.min).max(VOTING_LIMIT.max).optional(),
    action: z.enum(["start", "vote", "end"]),
    nodeId: NodeId.optional(),
    delta: z.union([z.literal(1), z.literal(-1)]).optional(),
  })
  .refine((v) => (v.action === "vote" ? !!v.nodeId : !v.nodeId && v.delta === undefined))
  .refine(
    (v) => v.action === "start" || (v.selectedIds === undefined && v.votesPerUser === undefined),
  );
export const workshopTimer = z
  .strictObject({
    boardId: BoardId,
    action: z.enum(["start", "pause", "stop"]),
    seconds: z.int().min(60).max(7200).multipleOf(60).optional(),
  })
  .refine((v) => v.action === "start" || v.seconds === undefined);
