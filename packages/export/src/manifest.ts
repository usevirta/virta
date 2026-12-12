import { Breakpoint, Page, PageId, Snapshot, type ProjectDocAccessor } from "@virta/schema";
import { readBreakpointSettings, readSnapshot } from "@virta/schema/ops";
import { z } from "zod";
import type { exportPages } from "./pages";

const CssWarning = z.strictObject({
  page: z.string(),
  kind: z.enum(["unsupported-at-rule", "unsupported-selector", "invalid-css"]),
  detail: z.string(),
});
export type CssWarning = z.infer<typeof CssWarning>;
const FrameWarning = z.strictObject({
  kind: z.enum(["missing-frame", "frame-capture-failed"]),
  frameId: z.string(),
});
export const MAX_WARNINGS = 50;
const ExportWarning = z.union([
  CssWarning,
  FrameWarning,
  z.strictObject({ kind: z.literal("stale-main-flow") }),
]);
export type ExportWarning = z.infer<typeof ExportWarning>;

export const ExportManifest = z
  .strictObject({
    warnings: z.array(ExportWarning).max(MAX_WARNINGS).optional(),
    version: z.uuid().nullable(),
    pages: z.array(
      Page.pick({ id: true, name: true, kind: true }).extend({
        slug: z.string().regex(/^[a-z0-9-]+$/),
      }),
    ),
    snapshots: z.array(Snapshot.pick({ id: true, pageId: true, name: true })),
    breakpoints: z.array(Breakpoint),
    defaultBreakpointId: z.string(),
    pageFiles: z.record(PageId, z.string().regex(/^(?:(?:src\/)?pages|emails)\/[a-z0-9-]+\.html$/)),
  })
  .refine(
    ({ pages, pageFiles, snapshots, breakpoints, defaultBreakpointId }) =>
      Object.keys(pageFiles).length === pages.length &&
      pages.every(({ id, slug, kind }) =>
        kind === "email"
          ? pageFiles[id] === `emails/${slug}.html`
          : pageFiles[id] === `pages/${slug}.html` || pageFiles[id] === `src/pages/${slug}.html`,
      ) &&
      snapshots.every(({ pageId }) => Object.hasOwn(pageFiles, pageId)) &&
      breakpoints.some(({ id }) => id === defaultBreakpointId),
    "Inconsistent export manifest",
  );
export type ExportManifest = z.infer<typeof ExportManifest>;

export function exportManifest(
  project: ProjectDocAccessor,
  pages: ReturnType<typeof exportPages>,
  warnings: ExportWarning[],
  versionId?: string,
): ExportManifest {
  const pageFiles = Object.fromEntries(pages.map(({ page, path }) => [page.id, path]));
  // Snapshot actions may contain typed values or storage data. Export metadata only.
  const snapshots = [];
  for (const id of project.snapshots.ids().sort()) {
    const entry = readSnapshot(project, id);
    if (entry?.id === id && Object.hasOwn(pageFiles, entry.pageId)) snapshots.push(entry);
  }
  return ExportManifest.parse({
    ...(warnings.length && { warnings }),
    version: versionId ?? null,
    pages: pages.map(({ page, slug }) => ({ id: page.id, name: page.name, kind: page.kind, slug })),
    snapshots,
    ...readBreakpointSettings(project),
    pageFiles,
  });
}
