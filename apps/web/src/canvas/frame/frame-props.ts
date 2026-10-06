import {
  Breakpoint,
  FrameNode,
  Page,
  Snapshot,
  type PageId,
  type ProjectDocAccessor,
  type SnapshotId,
} from "@virta/schema";
import { z } from "zod";
import { MAX_SIZE } from "../nodes/node-box";
import type * as Y from "yjs";

/** The frame fields the renderer needs; peers' values are validated, sizes clamped for rendering. */
export const FrameProps = FrameNode.pick({ viewport: true, clip: true, snapshotId: true }).extend({
  clip: z.boolean().catch(true),
  snapshotId: FrameNode.shape.snapshotId.catch(null),
});
export type FrameProps = z.infer<typeof FrameProps>;

export function readFrameProps(node: Y.Map<unknown>): FrameProps | null {
  const parsed = FrameProps.safeParse({
    viewport: node.get("viewport"),
    clip: node.get("clip"),
    snapshotId: node.get("snapshotId"),
  });
  if (!parsed.success) return null;
  const { viewport } = parsed.data;
  return {
    ...parsed.data,
    viewport: {
      ...viewport,
      width: Math.min(viewport.width, MAX_SIZE),
      height: viewport.height === "auto" ? "auto" : Math.min(viewport.height, MAX_SIZE),
    },
  };
}

export function sameFrameProps(a: FrameProps | null, b: FrameProps | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.clip === b.clip &&
    a.snapshotId === b.snapshotId &&
    a.viewport.breakpointId === b.viewport.breakpointId &&
    a.viewport.width === b.viewport.width &&
    a.viewport.height === b.viewport.height
  );
}

const PageLabel = Page.pick({ name: true, kind: true });
export type PageLabel = z.infer<typeof PageLabel>;

/** Name and kind of the frame's page, for the label; null when the page is missing. */
export function readPageLabel(
  project: ProjectDocAccessor,
  pageId: PageId | undefined,
): PageLabel | null {
  const page = PageLabel.safeParse(pageId ? project.pages.get(pageId) : undefined);
  return page.success ? page.data : null;
}

export function samePageLabel(a: PageLabel | null, b: PageLabel | null): boolean {
  if (a === null || b === null) return a === b;
  return a.name === b.name && a.kind === b.kind;
}

/** Name of the snapshot the frame shows; null for the page's default state or a missing one. */
export function readSnapshotName(
  project: ProjectDocAccessor,
  snapshotId: SnapshotId | null,
): string | null {
  const snapshot = Snapshot.pick({ name: true }).safeParse(
    snapshotId ? project.snapshots.get(snapshotId) : undefined,
  );
  return snapshot.success ? snapshot.data.name : null;
}

const Breakpoints = z.object({
  breakpoints: z.array(Breakpoint.pick({ id: true, name: true }).catch({ id: "", name: "" })),
});

/** Name of the project breakpoint the frame follows; null for a custom width. */
export function readBreakpointName(
  project: ProjectDocAccessor,
  breakpointId: string | undefined,
): string | null {
  if (!breakpointId) return null;
  const settings = Breakpoints.safeParse(project.meta.get("settings"));
  if (!settings.success) return null;
  return settings.data.breakpoints.find((entry) => entry.id === breakpointId)?.name ?? null;
}

/** Page metadata and source document of the frame's page; null when the page is missing. */
export type FramePage = { sourceDocId: string; meta: Page["meta"] };

export function readFramePage(
  project: ProjectDocAccessor,
  pageId: PageId | undefined,
): FramePage | null {
  const page = Page.pick({ sourceDocId: true, meta: true }).safeParse(
    pageId ? project.pages.get(pageId) : undefined,
  );
  return page.success ? page.data : null;
}

export function sameFramePage(a: FramePage | null, b: FramePage | null): boolean {
  if (a === null || b === null) return a === b;
  return a.sourceDocId === b.sourceDocId && JSON.stringify(a.meta) === JSON.stringify(b.meta);
}
