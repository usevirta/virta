import { escapeHtml } from "@virta/render";
import { readBoards, readFrameNode, readStartingPoints } from "@virta/schema/ops";
import type { FileTree } from "../file-tree";
import type { ExportWarning } from "../manifest";
import type { ExportOptions } from "../options";
import type { exportPages } from "../pages";
import type { ProjectDocAccessor } from "@virta/schema";

type Entries = ReturnType<typeof exportPages>;

function startPage(
  project: ProjectDocAccessor,
  entries: Entries,
  mainFlow: ExportOptions["mainFlow"],
  warnings: ExportWarning[],
) {
  const paths = new Map(entries.map(({ page, path }) => [page.id, path]));
  let firstStart: string | undefined;
  for (const board of readBoards(project)) {
    for (const point of readStartingPoints(project, board.id)) {
      const frame = readFrameNode(project, board.id, point.frameId);
      if (frame?.id !== point.frameId) continue;
      const path = paths.get(frame.pageId);
      if (!path) continue;
      if (!mainFlow || (board.id === mainFlow.boardId && point.id === mainFlow.startId))
        return path;
      firstStart ??= path;
    }
  }
  if (mainFlow) warnings.push({ kind: "stale-main-flow" });
  return firstStart ?? entries.find(({ page }) => page.kind === "screen")?.path;
}

export function packageStatic(
  project: ProjectDocAccessor,
  entries: Entries,
  tree: FileTree,
  mainFlow: ExportOptions["mainFlow"],
  warnings: ExportWarning[],
) {
  const links = entries.map(
    ({ page, path, slug }) => `<li><a href="${path}">${escapeHtml(page.name || slug)}</a></li>`,
  );
  const listing = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Pages</title></head>
<body><main><h1>Pages</h1><ol>${links.join("\n")}</ol></main></body></html>`;
  tree.set("_pages.html", listing);
  const path = startPage(project, entries, mainFlow, warnings);
  if (!path) {
    tree.set("index.html", listing);
    return;
  }
  tree.set(
    "index.html",
    `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0; url=${path}"><title>Start page</title></head>
<body><a href="${path}">Open start page</a></body></html>`,
  );
}
