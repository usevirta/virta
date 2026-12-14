import {
  FrameNode,
  Page,
  Snapshot,
  type PageId,
  type ProjectDocAccessor,
  type SnapshotId,
} from "@virta/schema";
import { readBreakpointSettings } from "@virta/schema/ops";
import { z } from "zod";
import { MAX_SIZE } from "../nodes/node-box";
import type * as Y from "yjs";

/** The frame fields the renderer needs; peers' values are validated, sizes clamped for rendering. */
export const FrameProps = FrameNode.pick({ viewport: true, clip: true, snapshotId: true }).extend({
  clip: z.boolean().catch(true),
  snapshotId: FrameNode.shape.snapshotId.catch(null),
  /** Token modes the frame forces (08); collections left out follow the board preview. */
  modes: FrameNode.shape.modes.catch(undefined),
  /** The grid style shown as an overlay (08); null or missing: none. */
  gridOverlay: FrameNode.shape.gridOverlay.catch(undefined),
});
export type FrameProps = z.infer<typeof FrameProps>;

export function readFrameProps(node: Y.Map<unknown>): FrameProps | null {
  const parsed = FrameProps.safeParse({
    viewport: node.get("viewport"),
    clip: node.get("clip"),
    snapshotId: node.get("snapshotId"),
    modes: node.get("modes"),
    gridOverlay: node.get("gridOverlay"),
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
    a.viewport.height === b.viewport.height &&
    JSON.stringify(a.modes ?? {}) === JSON.stringify(b.modes ?? {}) &&
    (a.gridOverlay ?? null) === (b.gridOverlay ?? null)
  );
}

const PageLabel = Page.pick({ name: true, kind: true, origin: true });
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
  return (
    a.name === b.name &&
    a.kind === b.kind &&
    a.origin?.wireframeSectionId === b.origin?.wireframeSectionId &&
    a.origin?.proposalId === b.origin?.proposalId &&
    a.origin?.detached === b.origin?.detached
  );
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

/** Name of the project breakpoint the frame follows; null for a custom width. */
export function readBreakpointName(
  project: ProjectDocAccessor,
  breakpointId: string | undefined,
): string | null {
  if (!breakpointId) return null;
  const { breakpoints } = readBreakpointSettings(project);
  return breakpoints.find((entry) => entry.id === breakpointId)?.name ?? null;
}

/** Page metadata and source document of the frame's page; null when the page is missing. */
const FramePage = Page.pick({
  sourceDocId: true,
  meta: true,
  deterministic: true,
  allowFrames: true,
});
export type FramePage = z.infer<typeof FramePage>;

export function readFramePage(
  project: ProjectDocAccessor,
  pageId: PageId | undefined,
): FramePage | null {
  const page = FramePage.safeParse(pageId ? project.pages.get(pageId) : undefined);
  return page.success ? page.data : null;
}

export function sameFramePage(a: FramePage | null, b: FramePage | null): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.sourceDocId === b.sourceDocId &&
    a.deterministic === b.deterministic &&
    (a.allowFrames ?? false) === (b.allowFrames ?? false) &&
    JSON.stringify(a.meta) === JSON.stringify(b.meta)
  );
}

const SnapshotReplay = Snapshot.pick({ pageId: true, actions: true, repair: true });
/** What the frame replays of its snapshot, and the repairs stored for it. */
export type SnapshotReplay = z.infer<typeof SnapshotReplay>;

/**
 * The snapshot the frame shows, when it exists and belongs to the frame's page; null for the
 * page's default state.
 */
export function readSnapshotReplay(
  project: ProjectDocAccessor,
  snapshotId: SnapshotId | null,
  pageId: PageId | undefined,
): SnapshotReplay | null {
  const snapshot = SnapshotReplay.safeParse(
    snapshotId ? project.snapshots.get(snapshotId) : undefined,
  );
  return snapshot.success && snapshot.data.pageId === pageId ? snapshot.data : null;
}

export function sameSnapshotReplay(a: SnapshotReplay | null, b: SnapshotReplay | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
