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
    /** Creates the source subdocument of a new component of the draft (idempotent). */
    createComponent: async (libraryId: string, componentId: ComponentId) =>
      (
        await api.json("POST", `/libraries/${libraryId}/components`, SourceResponse, {
          componentId,
        })
      ).sourceDocId,
  };
}
