import { z } from "zod";
import type { ApiClient } from "../../../app/api-client";

/** Asset kinds of the API (02 · `assets.kind`). */
export const ASSET_KINDS = ["image", "font", "icon", "video", "file", "script", "style"] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

export const Asset = z.object({
  id: z.string(),
  workspaceId: z.string(),
  projectId: z.string().nullable(),
  libraryId: z.string().nullable(),
  kind: z.enum(ASSET_KINDS),
  name: z.string(),
  mime: z.string(),
  size: z.number(),
  sha256: z.string(),
  width: z.number().nullable(),
  height: z.number().nullable(),
  createdBy: z.string(),
  createdAt: z.string(),
  /** `pending` while an SVG is sanitized; rejected assets are never listed. */
  status: z.enum(["pending", "ready", "rejected"]),
});
export type Asset = z.infer<typeof Asset>;

export const AssetAlias = z.object({ alias: z.string(), assetId: z.string() });
export type AssetAlias = z.infer<typeof AssetAlias>;

export const UploadTicket = z.discriminatedUnion("status", [
  z.object({ uploadId: z.string(), status: z.literal("exists") }),
  z.object({
    uploadId: z.string(),
    status: z.literal("upload"),
    upload: z.object({
      url: z.string(),
      method: z.literal("PUT").optional(),
      headers: z.record(z.string(), z.string()),
    }),
  }),
]);
export type UploadTicket = z.infer<typeof UploadTicket>;

/** Largest accepted upload per kind, in bytes (from the API's configuration). */
export const AssetLimits = z.object({ maxBytes: z.record(z.enum(ASSET_KINDS), z.number()) });
export type AssetLimits = z.infer<typeof AssetLimits>;

export const AssetStatus = z.object({
  id: z.string(),
  status: z.enum(["pending", "ready", "rejected"]),
});
export type AssetStatus = z.infer<typeof AssetStatus>;

const Via = z.array(z.string());

/** Where an asset is used (API `GET /projects/:id/asset-usages`). */
export const AssetUsage = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("page"),
    pageId: z.string(),
    name: z.string(),
    frame: z.object({ boardId: z.string(), nodeId: z.string() }).nullable(),
    via: Via,
  }),
  z.object({ kind: z.literal("component"), componentId: z.string(), name: z.string(), via: Via }),
  z.object({
    kind: z.literal("image"),
    boardId: z.string(),
    boardName: z.string(),
    nodeId: z.string(),
    via: Via,
  }),
  z.object({ kind: z.literal("iconSet"), iconSetId: z.string(), name: z.string(), via: Via }),
]);
export type AssetUsage = z.infer<typeof AssetUsage>;

const Usages = z.object({ usages: z.record(z.string(), z.array(AssetUsage)) });

export type UploadRequest = {
  name: string;
  mime: string;
  size: number;
  sha256: string;
  kind: AssetKind;
};

const Assets = z.array(Asset);
const Aliases = z.array(AssetAlias);
const Statuses = z.array(AssetStatus);

/** The asset endpoints of one project (09 · Storage, References). */
export function projectAssetsApi(api: ApiClient, projectId: string) {
  const aliasPath = `/projects/${projectId}/asset-aliases`;
  return {
    list: () => api.json("GET", `/assets?projectId=${encodeURIComponent(projectId)}`, Assets),
    aliases: () => api.json("GET", aliasPath, Aliases),
    requestUpload: (file: UploadRequest) =>
      api.json("POST", "/assets/upload-requests", UploadTicket, { projectId, ...file }),
    confirm: (uploadId: string, size?: { width: number; height: number }) =>
      api.json("POST", "/assets/confirm", Asset, { uploadId, ...size }),
    limits: () => api.json("GET", "/assets/limits", AssetLimits),
    /** Status of the caller's own uploads, rejected ones included (the list leaves them out). */
    statuses: (ids: readonly string[]) => api.json("POST", "/assets/statuses", Statuses, { ids }),
    /** Usages of every asset the project references, by asset id. */
    usages: () => api.json("GET", `/projects/${projectId}/asset-usages`, Usages),
    remove: (assetId: string) => api.send("DELETE", `/assets/${encodeURIComponent(assetId)}`),
    createAlias: (alias: string, assetId: string) =>
      api.json("POST", aliasPath, AssetAlias, { alias, assetId }),
    updateAlias: (alias: string, patch: { alias?: string; assetId?: string }) =>
      api.json("PATCH", `${aliasPath}/${encodeURIComponent(alias)}`, AssetAlias, patch),
    deleteAlias: (alias: string) => api.send("DELETE", `${aliasPath}/${encodeURIComponent(alias)}`),
  };
}
export type ProjectAssetsApi = ReturnType<typeof projectAssetsApi>;
