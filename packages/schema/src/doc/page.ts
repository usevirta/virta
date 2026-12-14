import { z } from "zod";
import { AssetId, DocId, NodeId, PageId } from "./ids";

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

/**
 * Page metadata stored in the project document. Sources (html, css, js,
 * managedCss) live in the page's own source document, referenced by
 * `sourceDocId` (02).
 */
export const Page = z.object({
  id: PageId,
  name: z.string(),
  sourceDocId: DocId,
  /**
   * Document title and meta tags. Stored per field (schema version 7): the title is its own key
   * and each tag its own entry with a fractional order key, so concurrent edits of the title and
   * of different tags all survive. Reads list the tags in order and always give their `id`;
   * a page written without ids gets new ones.
   */
  meta: z.object({
    title: z.string().optional(),
    tags: z.array(z.object({ id: z.string().optional(), name: z.string(), content: z.string() })),
  }),
  attachments: z.array(AssetId),
  datasets: z.record(z.string(), z.record(z.string(), z.unknown())),
  kind: PageKind,
  deterministic: z.boolean(),
  /** Page code may embed frames from blob, data and HTTPS URLs. Absent keeps them blocked. */
  allowFrames: z.boolean().optional(),
  origin: PageOrigin.optional(),
});
export type Page = z.infer<typeof Page>;

/** JSON content of a page source document. */
export const PageSource = z.object({
  html: z.string(),
  css: z.string(),
  js: z.string(),
  /** Rules written by the visual editor (04). */
  managedCss: z.string(),
});
export type PageSource = z.infer<typeof PageSource>;
