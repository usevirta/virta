import { z } from "zod";
import { CollectionId, LibraryId, PageId } from "./ids";
import { PageKind } from "./page";

export const WIREFRAME_BLOCK_GROUPS = {
  media: ["heading", "paragraph", "text", "icon", "image", "avatar", "video", "chart", "map"],
  controls: ["button", "input", "search", "select", "checkbox", "radio", "toggle"],
  content: ["card", "list", "table", "badge", "divider"],
  structure: ["nav", "sidebar", "footer", "hero", "tabs", "breadcrumb", "pagination", "modal"],
} as const;
export const WireframeBlock = z.enum(Object.values(WIREFRAME_BLOCK_GROUPS).flat());
export type WireframeBlock = z.infer<typeof WireframeBlock>;

export const WireframeLayout = z
  .object({
    kind: z.enum(["row", "column", "grid", "stack"]),
    columns: z.number().int().positive().optional(),
    gap: z.number().nonnegative().optional(),
    padding: z.number().nonnegative().optional(),
    align: z.enum(["start", "center", "end", "stretch"]).optional(),
    justify: z.enum(["start", "center", "end", "between"]).optional(),
  })
  .refine((layout) => layout.kind === "grid" || layout.columns === undefined, {
    path: ["columns"],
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

export const WireframeMeta = z
  .object({
    target: z.object({ breakpointId: z.string() }),
    pageKind: PageKind,
    brief: z.string(),
    tokenCollections: z.array(CollectionId).optional(),
    libraries: z.array(LibraryId).optional(),
    dataset: z.record(z.string(), z.unknown()).optional(),
    proposals: z.array(WireframeProposal),
    // One atomic map value decides the whole reviewed set. Concurrent appends stay active.
    adoption: z
      .object({
        adoptedId: z.string(),
        archivedIds: z.array(z.string()),
        deletedIds: z.array(z.string()),
      })
      .optional(),
  })
  .overwrite((meta) => {
    const { adoption } = meta;
    if (!adoption) return meta;
    const archived = new Set(adoption.archivedIds);
    const deleted = new Set(adoption.deletedIds);
    meta.proposals = meta.proposals.filter(({ id }) => !deleted.has(id));
    for (const proposal of meta.proposals) {
      if (proposal.id === adoption.adoptedId) proposal.status = "adopted";
      else if (archived.has(proposal.id) || proposal.status === "adopted")
        proposal.status = "archived";
    }
    return meta;
  });
export type WireframeMeta = z.infer<typeof WireframeMeta>;
