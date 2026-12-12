import {
  addPage,
  DocId,
  NodeId,
  SnapshotId,
  type ProjectDocAccessor,
  projectDoc,
} from "@virta/schema";
import {
  duplicateStateFrame,
  saveRecordedState,
  deleteNodes,
  moveNode,
  readZOrder,
} from "@virta/schema/ops";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  beginRecordingDuplicate,
  isolatedBoardEdit,
  saveRecordingDuplicate,
  createBoardUndo,
  type BoardUndo,
} from "./undo";

const id = (value: string) => NodeId.parse(value);
const nodes = (project: ProjectDocAccessor) => project.boards.at(BOARD)?.record("nodes");
const zOrder = (project: ProjectDocAccessor) => readZOrder(project, BOARD);

let undo: BoardUndo | null = null;
afterEach(() => {
  undo?.destroy();
  undo = null;
});

function setup() {
  const project = projectWith([frame("frame0000001", { x: 10, y: 20 }), frame("frame0000002")]);
  undo = createBoardUndo(project);
  return { project, undo };
}

describe("board undo", () => {
  it("isolates a board command from both neighboring edits", () => {
    const { project, undo } = setup();
    const frameId = id("frame0000001");
    const move = (x: number) => moveNode(project, BOARD, frameId, { x, y: 20 });
    const position = () => nodes(project)?.get(frameId)?.x;
    move(1);
    isolatedBoardEdit(project, () => move(2));
    move(3);
    undo.undo();
    expect(position()).toBe(2);
    undo.undo();
    expect(position()).toBe(1);
    undo.redo();
    expect(position()).toBe(2);
    undo.redo();
    expect(position()).toBe(3);
  });

  it("undoes and redoes a move", () => {
    const { project, undo } = setup();
    moveNode(project, BOARD, id("frame0000001"), { x: 300, y: 400 });
    expect(nodes(project)?.get(id("frame0000001"))).toMatchObject({ x: 300, y: 400 });

    expect(undo.undo()).toBe(true);
    expect(nodes(project)?.get(id("frame0000001"))).toMatchObject({ x: 10, y: 20 });

    expect(undo.redo()).toBe(true);
    expect(nodes(project)?.get(id("frame0000001"))).toMatchObject({ x: 300, y: 400 });
  });

  it("undoes a delete, restoring the node and its z-order slot", () => {
    const { project, undo } = setup();
    deleteNodes(project, BOARD, [id("frame0000001")]);
    expect(zOrder(project)).toEqual(["frame0000002"]);

    undo.undo();
    expect(zOrder(project)).toEqual(["frame0000001", "frame0000002"]);
    expect(nodes(project)?.get(id("frame0000001"))).toMatchObject({ x: 10, y: 20, w: 400 });

    undo.redo();
    expect(zOrder(project)).toEqual(["frame0000002"]);
  });

  it("merges edits inside the capture window and splits them after stopCapturing", () => {
    const { project, undo } = setup();
    moveNode(project, BOARD, id("frame0000001"), { x: 1, y: 1 });
    moveNode(project, BOARD, id("frame0000001"), { x: 2, y: 2 });
    undo.stopCapturing();
    moveNode(project, BOARD, id("frame0000001"), { x: 3, y: 3 });

    undo.undo();
    expect(nodes(project)?.get(id("frame0000001"))).toMatchObject({ x: 2, y: 2 });
    undo.undo();
    expect(nodes(project)?.get(id("frame0000001"))).toMatchObject({ x: 10, y: 20 });
    expect(undo.canUndo()).toBe(false);
    expect(undo.canRedo()).toBe(true);
  });

  it.each([false, true])(
    "rejoins a recording's creation only without intervening edits (%s)",
    (intervening) => {
      const { project, undo } = setup();
      const copy = beginRecordingDuplicate(project, () =>
        duplicateStateFrame(project, BOARD, id("frame0000001")),
      )!;
      addPage(
        project,
        {
          id: copy.pageId,
          name: "Cart",
          sourceDocId: DocId.parse(crypto.randomUUID()),
          meta: { tags: [] },
          attachments: [],
          datasets: {},
          kind: "screen",
          deterministic: true,
        },
        "system",
      );
      const seed = SnapshotId.parse("snap00000001");
      if (intervening) moveNode(project, BOARD, id("frame0000002"), { x: 30, y: 40 });
      saveRecordingDuplicate(project, copy.id, () =>
        saveRecordedState(
          project,
          BOARD,
          copy.id,
          copy.pageId,
          "Checkout",
          [{ t: "wait", ms: 100 }],
          true,
          seed,
        ),
      );
      undo.undo();
      expect(nodes(project)?.has(copy.id)).toBe(intervening);
      expect(project.snapshots.has(seed)).toBe(false);
      if (intervening)
        expect(nodes(project)?.get(id("frame0000002"))).toMatchObject({ x: 30, y: 40 });
      undo.redo();
      expect(nodes(project)?.get(copy.id)).toMatchObject({ snapshotId: seed });
      expect(project.snapshots.get(seed)?.name).toBe("Checkout");
    },
  );

  it("does not track changes made with other origins", () => {
    const { project, undo } = setup();
    nodes(project)?.at(id("frame0000001"))?.set("x", 99, "normalizer");
    nodes(project)?.at(id("frame0000001"))?.set("y", 99, "agent");
    expect(undo.canUndo()).toBe(false);
    expect(undo.undo()).toBe(false);
    expect(nodes(project)?.get(id("frame0000001"))).toMatchObject({ x: 99, y: 99 });
  });

  it("notifies subscribers when the stacks change", () => {
    const { project, undo } = setup();
    let calls = 0;
    const stop = undo.subscribe(() => calls++);
    moveNode(project, BOARD, id("frame0000001"), { x: 5, y: 5 });
    undo.undo();
    stop();
    moveNode(project, BOARD, id("frame0000001"), { x: 6, y: 6 });
    expect(calls).toBeGreaterThanOrEqual(2);
    const seen = calls;
    undo.stopCapturing();
    moveNode(project, BOARD, id("frame0000001"), { x: 7, y: 7 });
    expect(calls).toBe(seen);
  });
});

describe("undo with two clients", () => {
  /** Two replicas of one project kept in sync; remote updates carry a provider-like origin. */
  function pair() {
    const source = projectWith([frame("frame0000001"), frame("frame0000002")]);
    const peerDoc = new Y.Doc();
    Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(source.doc));
    const peer = projectDoc(peerDoc);
    const provider = { name: "provider" };
    source.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== provider) Y.applyUpdate(peerDoc, update, provider);
    });
    peerDoc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== provider) Y.applyUpdate(source.doc, update, provider);
    });
    return { mine: source, theirs: peer };
  }

  it("does not revert another client's changes", () => {
    const { mine, theirs } = pair();
    undo = createBoardUndo(mine);

    moveNode(mine, BOARD, id("frame0000001"), { x: 100, y: 100 });
    undo.stopCapturing();
    moveNode(theirs, BOARD, id("frame0000002"), { x: 500, y: 500 });
    expect(nodes(mine)?.get(id("frame0000002"))).toMatchObject({ x: 500, y: 500 });

    undo.undo();
    expect(nodes(mine)?.get(id("frame0000001"))).toMatchObject({ x: 0, y: 0 });
    expect(nodes(mine)?.get(id("frame0000002"))).toMatchObject({ x: 500, y: 500 });
    expect(nodes(theirs)?.get(id("frame0000001"))).toMatchObject({ x: 0, y: 0 });
    expect(nodes(theirs)?.get(id("frame0000002"))).toMatchObject({ x: 500, y: 500 });
    expect(undo.canUndo()).toBe(false);
  });

  it("has nothing to undo when only the other client edited", () => {
    const { mine, theirs } = pair();
    undo = createBoardUndo(mine);
    moveNode(theirs, BOARD, id("frame0000001"), { x: 42, y: 42 });
    expect(undo.canUndo()).toBe(false);
    expect(nodes(mine)?.get(id("frame0000001"))).toMatchObject({ x: 42, y: 42 });
  });

  it("keeps a peer's edit to the same node when undoing a move of another field", () => {
    const { mine, theirs } = pair();
    undo = createBoardUndo(mine);
    moveNode(mine, BOARD, id("frame0000001"), { x: 100, y: 0 });
    nodes(theirs)?.at(id("frame0000001"))?.set("rotation", 30, "user");
    undo.undo();
    expect(nodes(mine)?.get(id("frame0000001"))).toMatchObject({ x: 0, rotation: 30 });
  });
});
