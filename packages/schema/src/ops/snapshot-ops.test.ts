import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  addPage,
  DocId,
  NodeId,
  PageId,
  projectDoc,
  projectDocToJSON,
  SnapshotId,
  Vid,
  type Action,
  type ProjectDocAccessor,
} from "../index";
import { createOrphanRegistry } from "../vid/orphans";
import { createStartingPoint, readStartingPoints } from "./flow-ops";
import { setFramePage } from "./frame-ops";
import { BOARD, frame, projectWith, testUndo } from "./node-test-utils";
import {
  createSnapshot,
  deleteSnapshot,
  framesShowingSnapshot,
  moveSnapshot,
  readPageSnapshots,
  readSnapshot,
  renameSnapshot,
  setFrameSnapshot,
  setFramesSnapshot,
  shownSnapshotId,
  snapshotOrphanProvider,
} from "./snapshot-ops";

const PAGE = PageId.parse("page00000001");
const OTHER_PAGE = PageId.parse("page00000002");
const A = NodeId.parse("frame0000001");
const B = NodeId.parse("frame0000002");
const C = NodeId.parse("frame0000003");
const VID = Vid.parse("a1b2c3d4");
const OTHER_VID = Vid.parse("e5f6a7b8");

function setup(): ProjectDocAccessor {
  const project = projectWith([
    frame(A, { pageId: PAGE }),
    frame(B, { pageId: PAGE, x: 600 }),
    frame(C, { pageId: OTHER_PAGE, x: 1200 }),
  ]);
  for (const [id, name] of [
    [PAGE, "Home"],
    [OTHER_PAGE, "Pricing"],
  ] as const) {
    addPage(
      project,
      {
        id,
        name,
        sourceDocId: DocId.parse(
          id === PAGE
            ? "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"
            : "ffffffff-ffff-4fff-8fff-ffffffffffff",
        ),
        meta: { tags: [] },
        attachments: [],
        datasets: {},
        kind: "screen",
        deterministic: true,
      },
      "system",
    );
  }
  return project;
}

function create(project: ProjectDocAccessor, name: string, actions: Action[] = []): SnapshotId {
  const snapshot = createSnapshot(project, { pageId: PAGE, name, actions });
  if (!snapshot) throw new Error("snapshot not created");
  return snapshot.id;
}

const names = (project: ProjectDocAccessor, pageId = PAGE) =>
  readPageSnapshots(project, pageId).map((snapshot) => snapshot.name);

const frameSnapshot = (project: ProjectDocAccessor, id: NodeId) =>
  project.boards.at(BOARD)?.record("nodes")?.at(id)?.y.get("snapshotId");

describe("snapshot operations", () => {
  it("creates snapshots after the last one of their page, as one undo step each", () => {
    const project = setup();
    const undo = testUndo(project);
    create(project, " Empty cart ");
    undo.stopCapturing();
    create(project, "Promo applied", [{ t: "click", target: { vid: VID } }]);
    expect(names(project)).toEqual(["Empty cart", "Promo applied"]);
    expect(readPageSnapshots(project, PAGE)[1]?.actions).toHaveLength(1);
    expect(names(project, OTHER_PAGE)).toEqual([]);
    expect(undo.undo()).toBe(true);
    expect(names(project)).toEqual(["Empty cart"]);
  });

  it("refuses an empty name or a missing page", () => {
    const project = setup();
    expect(createSnapshot(project, { pageId: PAGE, name: "  " })).toBeNull();
    expect(createSnapshot(project, { pageId: PageId.parse("page00000009"), name: "X" })).toBeNull();
    expect(project.snapshots.ids()).toEqual([]);
  });

  it("renames a snapshot, trimming the name and refusing an empty one", () => {
    const project = setup();
    const id = create(project, "Draft");
    expect(renameSnapshot(project, id, "  Checked out ")).toBe(true);
    expect(readSnapshot(project, id)?.name).toBe("Checked out");
    expect(renameSnapshot(project, id, " ")).toBe(false);
    expect(renameSnapshot(project, SnapshotId.parse("snap00000009"), "X")).toBe(false);
    expect(readSnapshot(project, id)?.name).toBe("Checked out");
  });

  it("moves a snapshot writing only its own key", () => {
    const project = setup();
    const [one, two, three] = ["One", "Two", "Three"].map((name) => create(project, name));
    const before = readPageSnapshots(project, PAGE).map((s) => s.order);
    expect(moveSnapshot(project, three!, 0)).toBe(true);
    expect(names(project)).toEqual(["Three", "One", "Two"]);
    expect(readSnapshot(project, one!)?.order).toBe(before[0]);
    expect(readSnapshot(project, two!)?.order).toBe(before[1]);
    expect(moveSnapshot(project, three!, 9)).toBe(true);
    expect(names(project)).toEqual(["One", "Two", "Three"]);
    expect(moveSnapshot(project, three!, 2)).toBe(false);
  });

  it("orders snapshots without keys by id and gives the list keys when one moves between them", () => {
    const project = setup();
    for (const [id, name] of [
      ["snap00000002", "Second"],
      ["snap00000001", "First"],
      ["snap00000003", "Third"],
    ] as const) {
      project.snapshots.set(
        SnapshotId.parse(id),
        { id: SnapshotId.parse(id), pageId: PAGE, name, actions: [] },
        "system",
      );
    }
    project.snapshots.at(SnapshotId.parse("snap00000003"))?.set("order", "not a key!", "system");
    expect(names(project)).toEqual(["First", "Second", "Third"]);
    expect(moveSnapshot(project, SnapshotId.parse("snap00000003"), 1)).toBe(true);
    expect(names(project)).toEqual(["First", "Third", "Second"]);
  });

  it("shows a snapshot of the frame's page in the frame, or the default state", () => {
    const project = setup();
    const id = create(project, "Filled");
    expect(setFrameSnapshot(project, BOARD, A, id)).toBe(true);
    expect(frameSnapshot(project, A)).toBe(id);
    // Frame C shows another page: the snapshot does not belong to it.
    expect(setFrameSnapshot(project, BOARD, C, id)).toBe(false);
    expect(setFrameSnapshot(project, BOARD, A, null)).toBe(true);
    expect(frameSnapshot(project, A)).toBeNull();
    expect(setFrameSnapshot(project, BOARD, NodeId.parse("frame0000009"), id)).toBe(false);
  });

  it("shows a snapshot in several frames of one page as one undo step", () => {
    const project = setup();
    const id = create(project, "Filled");
    const undo = testUndo(project);
    expect(setFramesSnapshot(project, BOARD, [A, B], id)).toBe(true);
    expect([frameSnapshot(project, A), frameSnapshot(project, B)]).toEqual([id, id]);
    expect(undo.undo()).toBe(true);
    expect([frameSnapshot(project, A), frameSnapshot(project, B)]).toEqual([null, null]);
    // Frames of different pages change together or not at all.
    expect(setFramesSnapshot(project, BOARD, [A, C], null)).toBe(false);
    expect(setFramesSnapshot(project, BOARD, [], null)).toBe(false);
  });

  it("deleting a snapshot sends the frames showing it back to the default state", () => {
    const project = setup();
    const id = create(project, "Filled");
    const kept = create(project, "Other");
    setFrameSnapshot(project, BOARD, A, id);
    setFrameSnapshot(project, BOARD, B, kept);
    expect(framesShowingSnapshot(project, id)).toEqual([
      { boardId: BOARD, nodeId: A, name: undefined },
    ]);
    const undo = testUndo(project);
    expect(deleteSnapshot(project, id, "default")).toHaveLength(1);
    expect(project.snapshots.has(id)).toBe(false);
    expect(frameSnapshot(project, A)).toBeNull();
    expect(frameSnapshot(project, B)).toBe(kept);
    expect(undo.undo()).toBe(true);
    expect(project.snapshots.has(id)).toBe(true);
    expect(frameSnapshot(project, A)).toBe(id);
    expect(deleteSnapshot(project, SnapshotId.parse("snap00000009"), "default")).toBeNull();
  });

  it("deleting a snapshot can delete the frames showing it, with their starting points", () => {
    const project = setup();
    const id = create(project, "Filled");
    setFrameSnapshot(project, BOARD, A, id);
    createStartingPoint(project, BOARD, { frameId: A });
    const undo = testUndo(project);
    expect(deleteSnapshot(project, id, "delete")).toEqual([
      { boardId: BOARD, nodeId: A, name: undefined },
    ]);
    const nodes = project.boards.at(BOARD)?.record("nodes");
    expect(nodes?.has(A)).toBe(false);
    expect(nodes?.has(B)).toBe(true);
    expect(readStartingPoints(project, BOARD)).toEqual([]);
    expect(project.snapshots.has(id)).toBe(false);
    expect(undo.undo()).toBe(true);
    expect(nodes?.has(A)).toBe(true);
    expect(frameSnapshot(project, A)).toBe(id);
  });

  it("reads a frame whose snapshot is gone or of another page as the default state", () => {
    const project = setup();
    const id = create(project, "Filled");
    expect(shownSnapshotId(project, id, PAGE)).toBe(id);
    expect(shownSnapshotId(project, id, OTHER_PAGE)).toBeNull();
    expect(shownSnapshotId(project, SnapshotId.parse("snap00000009"), PAGE)).toBeNull();
    expect(shownSnapshotId(project, null, PAGE)).toBeNull();
  });
});

describe("orphaned snapshot actions", () => {
  it("reports actions of the page's snapshots that target a lost vid", () => {
    const project = setup();
    const id = create(project, "Checkout", [
      { t: "click", target: { vid: OTHER_VID } },
      { t: "type", target: { vid: VID }, text: "Ada" },
      { t: "drag", from: { vid: OTHER_VID }, to: { vid: VID } },
      { t: "wait", for: { target: { vid: VID }, state: "visible" } },
      { t: "press", key: "Enter" },
    ]);
    createSnapshot(project, {
      pageId: OTHER_PAGE,
      name: "Elsewhere",
      actions: [{ t: "click", target: { vid: VID } }],
    });
    const refs = snapshotOrphanProvider.find({ project, pageId: PAGE, lostVids: new Set([VID]) });
    expect(refs).toEqual([
      { kind: "snapshot-action", id, vid: VID, actionIndex: 1 },
      { kind: "snapshot-action", id, vid: VID, actionIndex: 2 },
      { kind: "snapshot-action", id, vid: VID, actionIndex: 3 },
    ]);
  });

  it("is found through the orphan registry once registered", () => {
    const project = setup();
    const id = create(project, "Checkout", [{ t: "click", target: { vid: VID } }]);
    const registry = createOrphanRegistry();
    const remove = registry.register(snapshotOrphanProvider);
    const query = { project, pageId: PAGE, lostVids: new Set<string>([VID]) };
    expect(registry.find(query)).toEqual([
      { kind: "snapshot-action", id, vid: VID, actionIndex: 0 },
    ]);
    remove();
    expect(registry.find(query)).toEqual([]);
  });
});

/**
 * Two disconnected peers starting from the same state: each runs its edit, then their updates are
 * merged in both orders; both merges must agree.
 */
function concurrently(
  base: ProjectDocAccessor,
  editA: (project: ProjectDocAccessor) => void,
  editB: (project: ProjectDocAccessor) => void,
) {
  const start = Y.encodeStateAsUpdate(base.doc);
  const peer = (clientID?: number) => {
    const doc = new Y.Doc();
    // Fixed ids for the editing peers: the winner of a same-field conflict is reproducible.
    if (clientID !== undefined) doc.clientID = clientID;
    Y.applyUpdate(doc, start);
    return projectDoc(doc);
  };
  const a = peer(1);
  const b = peer(2);
  editA(a);
  editB(b);
  const updateA = Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(base.doc));
  const updateB = Y.encodeStateAsUpdate(b.doc, Y.encodeStateVector(base.doc));
  const ab = peer();
  Y.applyUpdate(ab.doc, updateA);
  Y.applyUpdate(ab.doc, updateB);
  const ba = peer();
  Y.applyUpdate(ba.doc, updateB);
  Y.applyUpdate(ba.doc, updateA);
  expect(projectDocToJSON(ab.doc)).toEqual(projectDocToJSON(ba.doc));
  return [ab, ba] as const;
}

describe("concurrent snapshot edits", () => {
  it("keeps snapshots created by two peers at the end of the same page", () => {
    const base = setup();
    create(base, "Base");
    for (const merged of concurrently(
      base,
      (peer) => create(peer, "From A"),
      (peer) => create(peer, "From B"),
    )) {
      expect(names(merged)[0]).toBe("Base");
      expect(names(merged).slice(1).sort()).toEqual(["From A", "From B"]);
    }
  });

  it("merges a rename with a concurrent move of the same snapshot", () => {
    const base = setup();
    const [one, , three] = ["One", "Two", "Three"].map((name) => create(base, name));
    for (const merged of concurrently(
      base,
      (peer) => renameSnapshot(peer, three!, "Third"),
      (peer) => moveSnapshot(peer, three!, 0),
    )) {
      expect(names(merged)).toEqual(["Third", "One", "Two"]);
      expect(readSnapshot(merged, one!)?.name).toBe("One");
    }
  });

  it("keeps every snapshot when two peers move different ones into the same gap", () => {
    const base = setup();
    ["One", "Two", "Three", "Four"].map((name) => create(base, name));
    const [, , three, four] = readPageSnapshots(base, PAGE).map((s) => s.id);
    for (const merged of concurrently(
      base,
      (peer) => moveSnapshot(peer, three!, 1),
      (peer) => moveSnapshot(peer, four!, 1),
    )) {
      const list = names(merged);
      expect(list).toHaveLength(4);
      expect(list[0]).toBe("One");
      expect(list.slice(1, 3).sort()).toEqual(["Four", "Three"]);
      expect(list[3]).toBe("Two");
    }
  });

  it("lets a delete win over a concurrent rename", () => {
    const base = setup();
    const id = create(base, "Draft");
    for (const merged of concurrently(
      base,
      (peer) => deleteSnapshot(peer, id, "default"),
      (peer) => renameSnapshot(peer, id, "Renamed"),
    )) {
      expect(merged.snapshots.has(id)).toBe(false);
      expect(names(merged)).toEqual([]);
    }
  });

  it("degrades to the default state when a frame selects a snapshot deleted concurrently", () => {
    const base = setup();
    const id = create(base, "Filled");
    setFrameSnapshot(base, BOARD, A, id);
    for (const merged of concurrently(
      base,
      (peer) => deleteSnapshot(peer, id, "default"),
      (peer) => setFrameSnapshot(peer, BOARD, B, id),
    )) {
      expect(frameSnapshot(merged, A)).toBeNull();
      // B still points at the deleted snapshot: nothing rewrites it, it reads as the default.
      expect(frameSnapshot(merged, B)).toBe(id);
      expect(shownSnapshotId(merged, id, PAGE)).toBeNull();
      expect(framesShowingSnapshot(merged, id)).toEqual([]);
    }
  });

  it("leaves a frame moved to another page concurrently out of a snapshot delete", () => {
    const base = setup();
    const id = create(base, "Filled");
    for (const merged of concurrently(
      base,
      (peer) => setFramePage(peer, BOARD, A, OTHER_PAGE),
      (peer) => setFrameSnapshot(peer, BOARD, A, id),
    )) {
      // Per-field merge: A shows the other page with a snapshot id of the first one it ignores.
      expect(frameSnapshot(merged, A)).toBe(id);
      expect(framesShowingSnapshot(merged, id)).toEqual([]);
      expect(deleteSnapshot(merged, id, "delete")).toEqual([]);
      expect(merged.boards.at(BOARD)?.record("nodes")?.has(A)).toBe(true);
      expect(frameSnapshot(merged, A)).toBeNull();
    }
  });

  it("merges selections of different snapshots on different frames", () => {
    const base = setup();
    const one = create(base, "One");
    const two = create(base, "Two");
    for (const merged of concurrently(
      base,
      (peer) => setFrameSnapshot(peer, BOARD, A, one),
      (peer) => setFrameSnapshot(peer, BOARD, B, two),
    )) {
      expect(frameSnapshot(merged, A)).toBe(one);
      expect(frameSnapshot(merged, B)).toBe(two);
    }
  });
});
