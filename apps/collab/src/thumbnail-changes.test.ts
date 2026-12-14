import { addPage, DocId, PageId, SnapshotId } from "@virta/schema";
import { setPageAllowFrames } from "@virta/schema/ops";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { expect, it } from "vitest";
import * as Y from "yjs";
import { ThumbnailChanges } from "./thumbnail-changes";

it("invalidates every frame of the page whose embedded frame permission changed", () => {
  const a = frame("frame0000001");
  const b = frame("frame0000002");
  const other = frame("frame0000003", { pageId: PageId.parse("page00000002") });
  const project = projectWith([a, b, other]);
  addPage(
    project,
    {
      id: a.pageId,
      name: "Home",
      sourceDocId: DocId.parse("00000000-0000-4000-8000-000000000001"),
      meta: { tags: [] },
      attachments: [],
      datasets: {},
      kind: "screen",
      deterministic: false,
    },
    "system",
  );
  const changes = new ThumbnailChanges();
  changes.load(project.doc);
  for (const enabled of [true, false]) {
    setPageAllowFrames({ project, role: "editor" }, a.pageId, enabled);
    expect(changes.flush(project.doc, true)).toEqual([a.id, b.id]);
    expect(changes.flush(project.doc, true)).toEqual([]);
  }
  project.doc.destroy();
});

it("ignores movement and tracks resized or removed frames across overlapping flushes", () => {
  const a = frame("frame0000001");
  const b = frame("frame0000002");
  const project = projectWith([a, b]);
  const changes = new ThumbnailChanges();
  changes.load(project.doc);
  const nodes = project.boards.at(BOARD)!.record("nodes")!;
  nodes.set(a.id, { ...a, x: 10 }, "system");
  expect(changes.flush(project.doc, true)).toEqual([]);
  nodes.set(b.id, { ...b, viewport: { width: 320, height: 180 } }, "system");
  expect(changes.flush(project.doc, false)).toEqual([b.id]);
  expect(changes.flush(project.doc, true)).toEqual([b.id]);
  expect(changes.flush(project.doc, true)).toEqual([]);
  nodes.delete(a.id, "system");
  expect(changes.flush(project.doc, true)).toEqual([a.id]);
  expect(changes.flush(new Y.Doc(), true)).toBeNull();
  project.doc.destroy();
});

it("invalidates only the frame using the changed snapshot", () => {
  const id = SnapshotId.parse("snap00000001");
  const a = frame("frame0000001", { snapshotId: id });
  const project = projectWith([a, frame("frame0000002")]);
  const changes = new ThumbnailChanges();
  changes.load(project.doc);
  project.snapshots.set(id, { id, pageId: a.pageId, name: "State", actions: [] }, "system");
  expect(changes.flush(project.doc, true)).toEqual([a.id]);
  project.snapshots.at(id)?.set("name", "Renamed", "system");
  expect(changes.flush(project.doc, true)).toEqual([]);
  project.doc.destroy();
});
