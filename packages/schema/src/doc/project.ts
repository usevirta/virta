import { z } from "zod";
import { Board } from "./board";
import { BoardId, ImportId, PageId, SnapshotId } from "./ids";
import { ExternalImport } from "./imports";
import { LibraryContent } from "./library";
import { Page } from "./page";
import { Snapshot } from "./snapshot";
import { TokenSet } from "./tokens";

export const Breakpoint = z.object({
  id: z.string(),
  name: z.string(),
  width: z.number().positive(),
  height: z.number().positive().optional(),
});
export type Breakpoint = z.infer<typeof Breakpoint>;

export const ProjectSettings = z.object({
  breakpoints: z.array(Breakpoint),
  defaultBreakpointId: z.string(),
  visualEditor: z.object({ writeTailwind: z.boolean() }),
});
export type ProjectSettings = z.infer<typeof ProjectSettings>;

export const ProjectMeta = z.object({
  schemaVersion: z.number().int().nonnegative(),
  settings: ProjectSettings,
});
export type ProjectMeta = z.infer<typeof ProjectMeta>;

export const ProjectDoc = z.object({
  meta: ProjectMeta,
  boards: z.record(BoardId, Board),
  pages: z.record(PageId, Page),
  snapshots: z.record(SnapshotId, Snapshot),
  tokens: TokenSet,
  library: LibraryContent,
  imports: z.record(ImportId, ExternalImport),
});
export type ProjectDoc = z.infer<typeof ProjectDoc>;
