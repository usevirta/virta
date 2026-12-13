import { z } from "zod";
import { AUDIT_ACTIONS } from "./audit";
import { CommentBody } from "./comment-body";
import { CommentSettings, CommentSettingsPatch } from "./comment-settings";
import { VOTING_LIMIT } from "./doc/board";
import { ASSET_ALIAS_PATTERN, BoardId, ComponentId, NodeId } from "./doc/ids";
import { ImportOriginAllowlist } from "./doc/imports";
import { GitSource } from "./git-import";
import { historyInputs, historyOutputs } from "./history-agent";
import { libraryInputs, libraryOutputs } from "./library-agent";
import { SUPPORTED_LOCALES } from "./locales";
import { MCP_SCOPES } from "./mcp-scopes";
import { NotificationPage } from "./notifications";
import { WORKSPACE_ROLES } from "./permissions";
import { accessInputs, accessOutputs, MemberDirectory } from "./project-access";
import { UiPrefs, UiPrefsPatch } from "./ui-prefs";

export { versionFields, lockRequestFields } from "./history-agent";

export const CreateLink = z.strictObject({
  permission: z.enum(["view", "comment"]),
  allowAnonymous: z.boolean().default(false),
  prototype: z.strictObject({ boardId: BoardId, frameId: NodeId.optional() }).optional(),
  password: z.string().min(8).max(128).optional(),
  days: z.union([z.literal(1), z.literal(7), z.literal(30)]).optional(),
});

export const GitRepo = z
  .string()
  .max(250)
  .regex(/^[\w-]+\/[\w.-]+$/)
  .refine((name) => !name.endsWith("/..") && !name.endsWith("/."));
export const GitSettings = z.object({
  repo: GitRepo,
  branch: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[\w][\w./-]*$/)
    .refine(
      (value) =>
        !value.includes("..") &&
        !value.endsWith(".") &&
        value.split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".lock")),
    ),
  pathPrefix: z
    .string()
    .max(512)
    .overwrite((value) => value.replace(/\/$/, ""))
    .refine((value) => !value || value.split("/").every((part) => /^[\w-][\w.-]*$/.test(part))),
  autoSync: z.boolean().default(false),
  exportProfile: z.enum(["static", "vite", "agent"]),
});
export const SaveGitSettings = GitSettings.extend({ confirmRoot: z.boolean().optional() }).refine(
  (value) => value.pathPrefix !== "" || value.confirmRoot === true,
);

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
const projectId = z.uuid().toLowerCase();
const assetId = z.uuid().toLowerCase();
const alias = z.string().regex(ASSET_ALIAS_PATTERN);
const usageList = z.array(z.object({ kind: z.string(), via: z.array(z.string()) }).passthrough());
export const agentInputs = {
  "git.get": project,
  "git.connect": project.extend({
    repo: GitRepo,
    branch: GitSettings.shape.branch,
    path: GitSettings.shape.pathPrefix,
    profile: GitSettings.shape.exportProfile,
    autoSync: GitSettings.shape.autoSync,
    confirmRoot: z.boolean().optional(),
  }),
  "git.disconnect": project.extend({ confirm: z.literal(true) }),
  ...libraryInputs,
  ...accessInputs,
  ...historyInputs,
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
  "component.instances": z.strictObject({ projectId, componentId: ComponentId.optional() }),
  "component.count": z.strictObject({ projectId, componentId: ComponentId }),
  "asset.usages": z.strictObject({ projectId, assetId: assetId.optional() }),
  "asset.delete": z.strictObject({ projectId, assetId, force: z.boolean().optional() }),
  "asset.alias": z
    .strictObject({ projectId, op: z.enum(["set", "delete"]), alias, assetId: assetId.optional() })
    .refine((v) => (v.op === "set") === (v.assetId !== undefined)),
  "import.git": z
    .strictObject({
      projectId,
      op: z.enum(["create", "status", "rebuild", "update", "remove"]),
      id: z.uuid().optional(),
      ...GitSource.omit({ kind: true }).partial().shape,
      private: z.boolean().optional(),
    })
    .refine((v) => {
      if (v.op === "create") return !v.id && !!v.repo && !!v.ref && !!v.entry;
      if (!v.id || v.repo || v.build || v.private !== undefined) return false;
      return (v.op === "update") === !!(v.ref || v.entry);
    }),
  "session.whoami": empty,
  "workspace.get": empty,
  "member.list": page.extend({ includeDirectory: z.boolean().optional() }),
  "audit.list": page.extend({
    cursor: z.string().min(1).max(128).optional(),
    action: z.enum(AUDIT_ACTIONS).optional(),
    actorId: z.uuid().optional(),
  }),
};
export const agentOutputs = {
  "git.get": z.object({
    configured: z.boolean(),
    connection: GitSettings.nullable(),
    repositories: z.array(z.object({ repo: GitRepo, branch: z.string() })),
  }),
  "git.connect": GitSettings,
  "git.disconnect": z.object({ disconnected: z.literal(true) }),
  ...libraryOutputs,
  ...accessOutputs,
  ...historyOutputs,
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
  "component.instances": z.union([
    z.strictObject({ counts: z.record(z.string(), z.int()) }),
    z.strictObject({ instances: z.array(z.strictObject({ pageId: z.string(), vid: z.string() })) }),
  ]),
  "component.count": z.strictObject({ instances: z.int() }),
  "asset.usages": z.strictObject({ usages: z.union([usageList, z.record(z.string(), usageList)]) }),
  "asset.delete": z.strictObject({ deleted: z.boolean(), usages: usageList }),
  "asset.alias": z.strictObject({ alias, assetId: assetId.optional() }),
  "import.git": z.union([
    z.strictObject({ removed: z.boolean() }),
    z.strictObject({
      id: z.uuid(),
      status: z.string(),
      commit: z.string().nullable().optional(),
      log: z.string().optional(),
    }),
  ]),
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
    directory: MemberDirectory.optional(),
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
