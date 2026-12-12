import { locate } from "@virta/render/html-ops";
import { readBoards, readFlows, readFrameNode } from "@virta/schema/ops";
import { applyEdits, type TextEdit } from "@virta/schema/vid";
import { relativeTo, type FileTree } from "./file-tree";
import type { exportPages } from "./pages";
import type { PageId, ProjectDocAccessor } from "@virta/schema";

type Links = Map<string, string | null>;

/** Keep frame identity in JSON. Only unambiguous click destinations can collapse to one HTML file. */
export function exportFlows(
  project: ProjectDocAccessor,
  pages: ReturnType<typeof exportPages>,
  tree: FileTree,
) {
  const paths = new Map(pages.map(({ page, path }) => [page.id, path]));
  const links = new Map<PageId, Links>();
  const flows = [];
  for (const { id: boardId } of readBoards(project)) {
    for (const flow of readFlows(project, boardId)) {
      if (!("frameId" in flow.to)) continue;
      const from = readFrameNode(project, boardId, flow.from.frameId);
      const to = readFrameNode(project, boardId, flow.to.frameId);
      if (from?.id !== flow.from.frameId || to?.id !== flow.to.frameId) continue;
      const source = paths.get(from.pageId);
      const destination = paths.get(to.pageId);
      if (!source || !destination) continue;
      flows.push({
        ...flow,
        boardId,
        from: { ...flow.from, pageId: from.pageId, snapshotId: from.snapshotId },
        to: { ...flow.to, pageId: to.pageId, snapshotId: to.snapshotId },
      });
      if (flow.trigger !== "click" || flow.presentation !== "navigate") continue;
      const targets = links.get(from.pageId) ?? new Map<string, string | null>();
      const href = relativeTo(source, destination);
      const vid = flow.from.vid;
      targets.set(vid, targets.has(vid) && targets.get(vid) !== href ? null : href);
      links.set(from.pageId, targets);
    }
  }
  tree.set("flows.json", JSON.stringify(flows, null, 2));
  return links;
}

/** Patch the template once, before dataset expansion and vid stripping. Native anchors keep
 * their semantics. Other elements navigate on click without changing the page layout. */
export function staticFlowLinks(html: string, links?: Links) {
  if (!links?.size) return html;
  const { elements } = locate(html);
  const edits: TextEdit[] = [];
  for (const [vid, href] of links) {
    const element = elements.get(vid);
    if (!href || !element?.editable) continue;
    if (element.node.attrs.some(({ name }) => name === "href" || name === "onclick")) continue;
    const anchor = element.tagName === "a" || element.tagName === "area";
    const name = anchor ? "href" : "onclick";
    // Paths are generated exclusively from ASCII slugs. Never interpolate a flow URL.
    const value = anchor
      ? href
      : `event.preventDefault();event.stopPropagation();window.location.assign('${href}')`;
    edits.push({ index: element.nameEnd, deleteCount: 0, insert: ` ${name}="${value}"` });
  }
  return applyEdits(
    html,
    edits.sort((a, b) => a.index - b.index),
  );
}
