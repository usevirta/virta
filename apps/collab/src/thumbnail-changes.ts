import { projectDoc, FrameNode, renderableComponents } from "@virta/schema";
import { frameDataset, readPageDatasets } from "@virta/schema/ops";
import type * as Y from "yjs";

// Compare render inputs only. Moving frames, editing other nodes and renaming boards
// never change a frame's pixels. Shared styles and imports can affect every frame.
function inputs(doc: Y.Doc) {
  const project = projectDoc(doc);
  const shared = JSON.stringify([
    project.tokens.toJSON(),
    project.imports.toJSON(),
    renderableComponents(project).map(({ tag, props, slots, variants, encapsulation }) => ({
      tag,
      props,
      slots,
      variants,
      encapsulation,
    })),
  ]);
  const frames = new Map<string, string>();
  for (const board of project.boards.ids()) {
    const nodes = project.boards.at(board)?.record("nodes");
    if (!nodes) continue;
    for (const id of nodes.ids()) {
      if (nodes.at(id)?.get("type") !== "frame") continue;
      const parsed = FrameNode.safeParse(nodes.get(id));
      if (!parsed.success) continue;
      const { pageId, snapshotId, viewport, h, modes, dataset } = parsed.data;
      const page = project.pages.get(pageId);
      const snapshot = snapshotId && project.snapshots.get(snapshotId);
      frames.set(
        id,
        JSON.stringify([
          pageId,
          page?.sourceDocId,
          page?.meta,
          page?.deterministic,
          page?.allowFrames,
          frameDataset(readPageDatasets(project, pageId), dataset)?.values,
          snapshotId,
          snapshot && snapshot.pageId,
          snapshot && snapshot.actions,
          viewport,
          viewport.height === "auto" ? h : null,
          modes,
        ]),
      );
    }
  }
  return { shared, frames };
}

export class ThumbnailChanges {
  private roots = new WeakMap<
    Y.Doc,
    { previous: ReturnType<typeof inputs>; pending: Set<string> }
  >();

  load(doc: Y.Doc) {
    if (doc.share.has("boards")) this.roots.set(doc, { previous: inputs(doc), pending: new Set() });
  }

  flush(doc: Y.Doc, caughtUp: boolean) {
    const state = this.roots.get(doc);
    if (!state) return null;
    const next = inputs(doc);
    const { previous, pending } = state;
    for (const id of previous.frames.keys()) {
      if (previous.shared !== next.shared || previous.frames.get(id) !== next.frames.get(id))
        pending.add(id);
    }
    for (const id of next.frames.keys()) if (!previous.frames.has(id)) pending.add(id);
    state.previous = next;
    // The live document may already include edits buffered during the database write.
    const changed = [...pending];
    if (caughtUp) pending.clear();
    return changed;
  }
}
