import { Component, DocId, PROJECT_ROLES, type ComponentId } from "@virta/schema";
import { z } from "zod";
import type { ApiClient } from "../../app/api-client";

export const LibrarySchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  name: z.string(),
  /** Tag prefix of the library's components (`acme` for `acme-button`). */
  prefix: z.string(),
  /** `docs.id` of the library document: the draft. */
  docId: z.uuid(),
  /** The caller's role, from their workspace membership. */
  role: z.enum(PROJECT_ROLES),
  createdAt: z.string(),
  /** Number of the latest published version; null before the first publish. */
  latestVersion: z.number().int().positive().nullable(),
  /** Projects linking the library: it cannot be deleted while any does. */
  linkedProjects: z.number().int().nonnegative(),
});
export type Library = z.infer<typeof LibrarySchema>;
export const LibraryListSchema = z.array(LibrarySchema);

export const LIBRARY_NAME_MAX = 120;
export const LIBRARY_PREFIX_MAX = 32;

export const LibraryVersionSchema = z.object({
  id: z.string(),
  number: z.number().int().positive(),
  changelog: z.string(),
  publishedAt: z.string(),
  publishedBy: z.object({ id: z.string(), name: z.string() }),
});
export type LibraryVersion = z.infer<typeof LibraryVersionSchema>;
export const LibraryVersionListSchema = z.array(LibraryVersionSchema);

const ChangeKind = z.enum(["added", "changed", "removed"]);
/** A component or token of the draft that differs from the latest published version. */
export const LibraryChangeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("component"),
    change: ChangeKind,
    id: z.string(),
    name: z.string(),
    tag: z.string(),
  }),
  z.object({
    kind: z.literal("token"),
    change: ChangeKind,
    type: z.enum(["variable", "textStyle", "effectStyle", "gridStyle"]),
    id: z.string(),
    name: z.string(),
  }),
]);
export type LibraryChange = z.infer<typeof LibraryChangeSchema>;
/** A master of a linked library with its sources, as the project renders it. */
export const LinkedComponentSchema = z.intersection(
  Component,
  z.object({ template: z.string(), css: z.string(), js: z.string() }),
);
export type LinkedComponent = z.infer<typeof LinkedComponentSchema>;

export const LibraryChangesSchema = z.object({
  /** Latest published version the draft is compared to; null before the first publish. */
  base: z.number().int().positive().nullable(),
  changes: z.array(LibraryChangeSchema),
  removed: z.object({ components: z.array(LinkedComponentSchema), tokens: z.unknown() }).optional(),
});
export type LibraryChanges = z.infer<typeof LibraryChangesSchema>;
const Published = LibraryVersionSchema.extend({ changes: z.array(LibraryChangeSchema) });

export const CHANGELOG_MAX = 5_000;

const SourceResponse = z.object({ sourceDocId: DocId });
const Deleted = z.object({ deleted: z.literal(true) });

const VersionRef = z.object({ id: z.string(), number: z.number().int().positive() });
const LinkVersion = VersionRef.extend({ changelog: z.string(), publishedAt: z.string() });
export type LinkVersion = z.infer<typeof LinkVersion>;

/** A workspace library linked to the project, and where the project stands on it (M5-12). */
export const LinkSchema = z.object({
  libraryId: z.string(),
  name: z.string(),
  prefix: z.string(),
  /** The version the project reads the library at. */
  pinned: VersionRef.nullable(),
  latest: LinkVersion.nullable(),
  /** Components accepted one by one, read at another version than `pinned`. */
  componentPins: z.array(z.object({ componentId: z.string(), number: z.number().int() })),
  /** Components and tokens that differ from the latest version. */
  updates: z.number().int().nonnegative(),
});
export type Link = z.infer<typeof LinkSchema>;
export const LinkListSchema = z.array(LinkSchema);

const ComponentUpdate = z.object({
  kind: z.literal("component"),
  change: ChangeKind,
  id: z.string(),
  name: z.string(),
  tag: z.string(),
  before: LinkedComponentSchema.nullable(),
  after: LinkedComponentSchema.nullable(),
});
export const LinkUpdatesSchema = z.object({
  pinned: VersionRef.nullable(),
  latest: LinkVersion.nullable(),
  /** Versions published after the pinned one, newest first. */
  versions: z.array(LinkVersion),
  changes: z.array(z.discriminatedUnion("kind", [ComponentUpdate, LibraryChangeSchema.options[1]])),
});
export type LinkUpdates = z.infer<typeof LinkUpdatesSchema>;
export type LinkUpdate = LinkUpdates["changes"][number];

/** The content of every linked library at the versions the project reads it at. */
export const LinkedLibrariesSchema = z.array(
  z.object({
    libraryId: z.string(),
    name: z.string(),
    prefix: z.string(),
    components: z.array(LinkedComponentSchema),
    /** The token set as stored: readers normalize it. */
    tokens: z.unknown(),
  }),
);
export type LinkedLibraries = z.infer<typeof LinkedLibrariesSchema>;

const count = z.number().int().nonnegative();
export const CopyPreviewSchema = z.object({
  components: count,
  tokens: count,
  assets: count,
  instances: count,
});
const Usage = z.object({ instances: z.number().int().nonnegative() });

/** The linked libraries of a project, and their content (`LinkedLibrariesSchema`) under `/content`. */
export const linksPath = (projectId: string) => `/projects/${projectId}/libraries`;

/** The library links of a project (07 · Global library, M5-12). */
export function linksApi(api: Pick<ApiClient, "json" | "send">, projectId: string) {
  const base = linksPath(projectId);
  return {
    previewPath: (libraryId: string, versionId: string) =>
      `${base}/${libraryId}/versions/${versionId}/copy-preview`,
    copy: (
      libraryId: string,
      input: { name: string; versionId: string; prefix: string; replace: boolean },
    ) => api.json("POST", `${base}/${libraryId}/copy`, z.object({ id: z.uuid() }), input),
    updatesPath: (libraryId: string) => `${base}/${libraryId}/updates`,
    /** Links at the latest version; rejects with `conflict` before the first publish. */
    link: (libraryId: string) => api.json("POST", base, LinkSchema, { libraryId }),
    unlink: (libraryId: string) => api.send("DELETE", `${base}/${libraryId}`),
    /** Instances of the library's components in the project. */
    usage: async (libraryId: string) =>
      (await api.json("GET", `${base}/${libraryId}/usage`, Usage)).instances,
    /** Moves the link to a version: "Accept all" with the latest one. */
    pin: (libraryId: string, versionId: string) =>
      api.json("PUT", `${base}/${libraryId}/pin`, LinkSchema, { versionId }),
    /** Accepts the latest version of one component. */
    accept: (libraryId: string, componentId: string) =>
      api.json("POST", `${base}/${libraryId}/components/${componentId}/accept`, LinkSchema),
  };
}

/** The workspace library endpoints of the API (07 · Global library). */
export function librariesApi(api: Pick<ApiClient, "json">) {
  return {
    listPath: (workspaceId: string) => `/workspaces/${workspaceId}/libraries`,
    get: (libraryId: string) => api.json("GET", `/libraries/${libraryId}`, LibrarySchema),
    /** Rejects with `conflict` when another library of the workspace has the prefix. */
    create: (workspaceId: string, input: { name: string; prefix: string }) =>
      api.json("POST", `/workspaces/${workspaceId}/libraries`, LibrarySchema, input),
    rename: (libraryId: string, name: string) =>
      api.json("PATCH", `/libraries/${libraryId}`, LibrarySchema, { name }),
    /** Rejects with `conflict` while projects link the library. */
    remove: async (libraryId: string) => {
      await api.json("DELETE", `/libraries/${libraryId}`, Deleted);
    },
    versionsPath: (libraryId: string) => `/libraries/${libraryId}/versions`,
    versionChangesPath: (libraryId: string, versionId: string) =>
      `/libraries/${libraryId}/versions/${versionId}/changes`,
    changesPath: (libraryId: string) => `/libraries/${libraryId}/changes`,
    /** Publishes the draft as the next version; rejects with `conflict` when nothing changed. */
    publish: (libraryId: string, changelog: string) =>
      api.json("POST", `/libraries/${libraryId}/versions`, Published, { changelog }),
    /** Creates the source subdocument of a new component of the draft (idempotent). */
    createComponent: async (libraryId: string, componentId: ComponentId) =>
      (
        await api.json("POST", `/libraries/${libraryId}/components`, SourceResponse, {
          componentId,
        })
      ).sourceDocId,
  };
}
