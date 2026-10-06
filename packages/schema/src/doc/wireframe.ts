import { z } from "zod";
import { CollectionId, LibraryId, PageId } from "./ids";
import { PageKind } from "./page";

export const WireframeBlock = z.enum([
  "heading",
  "paragraph",
  "text",
  "icon",
  "image",
  "avatar",
  "video",
  "chart",
  "map",
  "button",
  "input",
  "search",
  "select",
  "checkbox",
  "radio",
  "toggle",
  "card",
  "list",
  "table",
  "badge",
  "divider",
  "nav",
  "sidebar",
  "footer",
  "hero",
  "tabs",
  "breadcrumb",
  "pagination",
  "modal",
]);
export type WireframeBlock = z.infer<typeof WireframeBlock>;

export const WireframeLayout = z.object({
  kind: z.enum(["row", "column", "grid", "stack"]),
  columns: z.number().int().positive().optional(),
  gap: z.number().nonnegative().optional(),
  padding: z.number().nonnegative().optional(),
  align: z.enum(["start", "center", "end", "stretch"]).optional(),
  justify: z.enum(["start", "center", "end", "between"]).optional(),
});
export type WireframeLayout = z.infer<typeof WireframeLayout>;

export const WireframeProposal = z.object({
  id: z.string(),
  label: z.string(),
  pages: z.array(z.object({ screenKey: z.string(), pageId: PageId })),
  status: z.enum(["active", "adopted", "archived"]),
  createdAt: z.iso.datetime(),
});
export type WireframeProposal = z.infer<typeof WireframeProposal>;

export const WireframeMeta = z.object({
  target: z.object({ breakpointId: z.string() }),
  pageKind: PageKind,
  brief: z.string(),
  tokenCollections: z.array(CollectionId).optional(),
  libraries: z.array(LibraryId).optional(),
  dataset: z.record(z.string(), z.unknown()).optional(),
  proposals: z.array(WireframeProposal),
});
export type WireframeMeta = z.infer<typeof WireframeMeta>;
