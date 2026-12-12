import { DocId, PROJECT_ROLES, type ComponentId } from "@virta/schema";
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
export const LibraryChangesSchema = z.object({
  /** Latest published version the draft is compared to; null before the first publish. */
  base: z.number().int().positive().nullable(),
  changes: z.array(LibraryChangeSchema),
});
export type LibraryChanges = z.infer<typeof LibraryChangesSchema>;
const Published = LibraryVersionSchema.extend({ changes: z.array(LibraryChangeSchema) });

export const CHANGELOG_MAX = 5_000;

const SourceResponse = z.object({ sourceDocId: DocId });
const Deleted = z.object({ deleted: z.literal(true) });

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
