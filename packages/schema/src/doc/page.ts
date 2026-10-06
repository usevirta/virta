import { z } from "zod";
import { AssetId, NodeId, PageId } from "./ids";

export const PageKind = z.enum(["screen", "email", "fragment"]);
export type PageKind = z.infer<typeof PageKind>;

export const PageOrigin = z.object({
  wireframeSectionId: NodeId,
  proposalId: z.string(),
  screenKey: z.string(),
  generatedAt: z.iso.datetime(),
  detached: z.boolean(),
});
export type PageOrigin = z.infer<typeof PageOrigin>;

export const Page = z.object({
  id: PageId,
  name: z.string(),
  files: z.object({ html: z.string(), css: z.string(), js: z.string() }),
  meta: z.object({
    title: z.string().optional(),
    tags: z.array(z.object({ name: z.string(), content: z.string() })),
  }),
  managedCss: z.string(),
  attachments: z.array(AssetId),
  datasets: z.record(z.string(), z.record(z.string(), z.unknown())),
  kind: PageKind,
  deterministic: z.boolean(),
  origin: PageOrigin.optional(),
});
export type Page = z.infer<typeof Page>;
