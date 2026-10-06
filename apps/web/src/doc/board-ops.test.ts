import { addBoard, BoardId, NodeId, transactionOrigin } from "@virta/schema";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { readBoards } from "../features/editor/boards";
import {
  createBoard,
  deleteBoard,
  DEFAULT_BOARD_ID,
  ensureBoard,
  moveLayer,
  nextBoardName,
  renameBoard,
  renameNode,
  reorderBoard,
  setNodeLocked,
} from "./board-ops";
import { createNode } from "./node-ops";
import { BOARD, emptyProject, flow, frame, group } from "./node-test-utils";
import { createBoardUndo } from "./undo";

const nid = (value: string) => NodeId.parse(value);
const names = (project: ReturnType<typeof emptyProject>) =>
  readBoards(project).map((board) => board.name);
const zOrder = (project: ReturnType<typeof emptyProject>) =>
  project.boards.at(BOARD)?.list("zOrder")?.toArray();

function withBoards(count: number) {
  const project = emptyProject();
  for (let n = 2; n <= count; n++) createBoard(project, `Board ${n}`);
  return project;
}

describe("createBoard", () => {
  it("appends an empty board in one user transaction", () => {
    const project = emptyProject();
    const origins: unknown[] = [];
    project.doc.on("afterTransaction", (tx: Y.Transaction) => origins.push(transactionOrigin(tx)));
    const id = createBoard(project, "  Checkout  ");
    expect(origins).toEqual(["user"]);
    expect(readBoards(project).map((board) => [board.id, board.name, board.order])).toEqual([
      [BOARD, "Board 1", 0],
      [id, "Checkout", 1],
    ]);
    expect(project.boards.at(id)?.record("nodes")?.size).toBe(0);
  });

  it("names a board without a name with the next free Board N", () => {
    const project = emptyProject();
    createBoard(project, "Board 2");
    expect(nextBoardName(project)).toBe("Board 3");
    createBoard(project);
    expect(names(project)).toEqual(["Board 1", "Board 2", "Board 3"]);
  });

  it("is undoable as one step", () => {
    const project = emptyProject();
    const undo = createBoardUndo(project);
    createBoard(project, "Two");
    expect(names(project)).toEqual(["Board 1", "Two"]);
    undo.undo();
    expect(names(project)).toEqual(["Board 1"]);
    undo.destroy();
  });
});

describe("renameBoard", () => {
  it("trims, caps the length and writes one user transaction", () => {
    const project = emptyProject();
    const origins: unknown[] = [];
    project.doc.on("afterTransaction", (tx: Y.Transaction) => origins.push(transactionOrigin(tx)));
    expect(renameBoard(project, BOARD, `  ${"x".repeat(100)}  `)).toBe(true);
    expect(names(project)).toEqual(["x".repeat(80)]);
    expect(origins).toEqual(["user"]);
  });

  it("refuses a blank name and a missing board", () => {
    const project = emptyProject();
    expect(renameBoard(project, BOARD, "   ")).toBe(false);
    expect(renameBoard(project, BoardId.parse("missing00000"), "Home")).toBe(false);
    expect(names(project)).toEqual(["Board 1"]);
  });
});

describe("reorderBoard", () => {
  it("moves a board between two others with a fractional order, touching only that board", () => {
    const project = withBoards(3);
    const [first, second, third] = readBoards(project);
    const before = [first, second, third].map((board) => board?.order);
    expect(reorderBoard(project, third?.id as BoardId, 1)).toBe(true);
    expect(names(project)).toEqual(["Board 1", "Board 3", "Board 2"]);
    const after = readBoards(project);
    expect(after[0]?.order).toBe(before[0]);
    expect(after[2]?.order).toBe(before[1]);
    expect(after[1]?.order).toBe(0.5);
  });

  it("moves to the start and to the end", () => {
    const project = withBoards(3);
    const [first, , third] = readBoards(project);
    reorderBoard(project, third?.id as BoardId, 0);
    expect(names(project)).toEqual(["Board 3", "Board 1", "Board 2"]);
    reorderBoard(project, first?.id as BoardId, 99);
    expect(names(project)).toEqual(["Board 3", "Board 2", "Board 1"]);
  });

  it("does nothing when the board is already there or missing", () => {
    const project = withBoards(2);
    expect(reorderBoard(project, BOARD, 0)).toBe(false);
    expect(reorderBoard(project, BoardId.parse("missing00000"), 0)).toBe(false);
  });

  it("renumbers the boards when the gap is exhausted", () => {
    const project = withBoards(3);
    const [first, second, third] = readBoards(project);
    project.boards.at(first?.id as BoardId)?.set("order", 0, "system");
    project.boards.at(second?.id as BoardId)?.set("order", 1e-9, "system");
    project.boards.at(third?.id as BoardId)?.set("order", 2e-9, "system");
    expect(reorderBoard(project, third?.id as BoardId, 1)).toBe(true);
    expect(names(project)).toEqual(["Board 1", "Board 3", "Board 2"]);
    expect(readBoards(project).map((board) => board.order)).toEqual([0, 1, 2]);
  });

  it("is one undo step", () => {
    const project = withBoards(3);
    const undo = createBoardUndo(project);
    const third = readBoards(project)[2];
    reorderBoard(project, third?.id as BoardId, 0);
    undo.undo();
    expect(names(project)).toEqual(["Board 1", "Board 2", "Board 3"]);
    undo.destroy();
  });
});

describe("deleteBoard", () => {
  it("removes the board with its nodes, flows and starting points, undoably", () => {
    const project = withBoards(2);
    const second = readBoards(project)[1]?.id as BoardId;
    createNode(project, BOARD, frame("frame0000001"));
    createNode(project, BOARD, frame("frame0000002"));
    project.boards
      .at(BOARD)
      ?.record("flows")
      ?.set(
        flow("flow00000001", "frame0000001", "frame0000002").id,
        flow("flow00000001", "frame0000001", "frame0000002"),
        "system",
      );
    const undo = createBoardUndo(project);
    expect(deleteBoard(project, BOARD)).toBe(true);
    expect(names(project)).toEqual(["Board 2"]);
    expect(project.boards.at(BOARD)).toBeUndefined();
    expect(project.boards.at(second)).toBeDefined();
    undo.undo();
    expect(names(project)).toEqual(["Board 1", "Board 2"]);
    expect(project.boards.at(BOARD)?.record("nodes")?.ids()).toHaveLength(2);
    expect(project.boards.at(BOARD)?.record("flows")?.ids()).toHaveLength(1);
    undo.destroy();
  });

  it("never deletes the last board", () => {
    const project = emptyProject();
    expect(deleteBoard(project, BOARD)).toBe(false);
    expect(names(project)).toEqual(["Board 1"]);
  });

  it("ignores boards that do not exist", () => {
    const project = withBoards(2);
    expect(deleteBoard(project, BoardId.parse("missing00000"))).toBe(false);
    expect(readBoards(project)).toHaveLength(2);
  });

  it("keeps working when the other boards were added by a peer", () => {
    const project = emptyProject();
    addBoard(
      project,
      {
        id: BoardId.parse("peerboard001"),
        name: "Peer",
        order: 5,
        nodes: {},
        zOrder: [],
        flows: {},
        startingPoints: {},
      },
      "system",
    );
    expect(deleteBoard(project, BOARD)).toBe(true);
    expect(names(project)).toEqual(["Peer"]);
  });
});

describe("renameNode and setNodeLocked", () => {
  it("sets, trims and clears the layer name", () => {
    const project = emptyProject();
    createNode(project, BOARD, frame("frame0000001"));
    expect(renameNode(project, BOARD, nid("frame0000001"), "  Hero  ")).toBe(true);
    expect(project.boards.at(BOARD)?.record("nodes")?.get(nid("frame0000001"))?.name).toBe("Hero");
    renameNode(project, BOARD, nid("frame0000001"), " ");
    expect(project.boards.at(BOARD)?.record("nodes")?.get(nid("frame0000001"))?.name).toBe(
      undefined,
    );
    expect(renameNode(project, BOARD, nid("missing00000"), "x")).toBe(false);
  });

  it("toggles the layout lock", () => {
    const project = emptyProject();
    createNode(project, BOARD, frame("frame0000001"));
    expect(setNodeLocked(project, BOARD, nid("frame0000001"), true)).toBe(true);
    expect(project.boards.at(BOARD)?.record("nodes")?.get(nid("frame0000001"))?.locked).toBe(true);
    setNodeLocked(project, BOARD, nid("frame0000001"), false);
    expect(project.boards.at(BOARD)?.record("nodes")?.get(nid("frame0000001"))?.locked).toBe(false);
  });
});

describe("ensureBoard", () => {
  it("creates Board 1 only when the project has no board", () => {
    const project = emptyProject();
    expect(ensureBoard(project)).toBe(false);
    project.boards.delete(BOARD, "user");
    expect(ensureBoard(project)).toBe(true);
    expect(readBoards(project).map((board) => [board.id, board.name])).toEqual([
      [DEFAULT_BOARD_ID, "Board 1"],
    ]);
    expect(ensureBoard(project)).toBe(false);
  });

  it("merges concurrent creations by two peers into one board", () => {
    const a = emptyProject();
    a.boards.delete(BOARD, "user");
    const b = emptyProject();
    b.boards.delete(BOARD, "user");
    ensureBoard(a);
    ensureBoard(b);
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
    expect(readBoards(a)).toHaveLength(1);
    expect(readBoards(b)).toHaveLength(1);
  });
});

describe("moveLayer", () => {
  it("drops duplicate z-order entries left by concurrent moves", () => {
    const project = emptyProject();
    for (const n of ["a", "b", "c"]) createNode(project, BOARD, frame(`frame000000${n}`));
    const list = project.boards.at(BOARD)?.list("zOrder");
    list?.push([nid("frame000000a")], "system");
    expect(zOrder(project)).toHaveLength(4);
    moveLayer(project, BOARD, nid("frame000000b"), nid("frame000000c"), "above");
    expect(zOrder(project)).toEqual(["frame000000a", "frame000000c", "frame000000b"]);
  });

  function three() {
    const project = emptyProject();
    for (const n of ["a", "b", "c"]) createNode(project, BOARD, frame(`frame000000${n}`));
    return project;
  }

  it("puts a layer in front of or behind a sibling", () => {
    const project = three();
    expect(moveLayer(project, BOARD, nid("frame000000a"), nid("frame000000c"), "above")).toBe(true);
    expect(zOrder(project)).toEqual(["frame000000b", "frame000000c", "frame000000a"]);
    expect(moveLayer(project, BOARD, nid("frame000000a"), nid("frame000000b"), "below")).toBe(true);
    expect(zOrder(project)).toEqual(["frame000000a", "frame000000b", "frame000000c"]);
  });

  it("does nothing when the order would not change", () => {
    const project = three();
    expect(moveLayer(project, BOARD, nid("frame000000a"), nid("frame000000b"), "below")).toBe(
      false,
    );
    expect(moveLayer(project, BOARD, nid("frame000000a"), nid("frame000000a"), "above")).toBe(
      false,
    );
  });

  it("refuses to cross parents", () => {
    const project = emptyProject();
    createNode(project, BOARD, group("group0000001"));
    createNode(project, BOARD, frame("frame0000001", { parentId: nid("group0000001") }));
    createNode(project, BOARD, frame("frame0000002"));
    expect(moveLayer(project, BOARD, nid("frame0000001"), nid("frame0000002"), "above")).toBe(
      false,
    );
  });

  it("moves a node together with its descendants and keeps them in order", () => {
    const project = emptyProject();
    createNode(project, BOARD, group("group0000001"));
    createNode(project, BOARD, frame("frame0000001", { parentId: nid("group0000001") }));
    createNode(project, BOARD, frame("frame0000002", { parentId: nid("group0000001") }));
    createNode(project, BOARD, frame("frame0000003"));
    expect(moveLayer(project, BOARD, nid("group0000001"), nid("frame0000003"), "above")).toBe(true);
    expect(zOrder(project)).toEqual([
      "frame0000003",
      "group0000001",
      "frame0000001",
      "frame0000002",
    ]);
    moveLayer(project, BOARD, nid("frame0000003"), nid("group0000001"), "above");
    expect(zOrder(project)).toEqual([
      "group0000001",
      "frame0000001",
      "frame0000002",
      "frame0000003",
    ]);
  });

  it("reorders locked layers and is one undo step", () => {
    const project = three();
    setNodeLocked(project, BOARD, nid("frame000000a"), true);
    const undo = createBoardUndo(project);
    undo.stopCapturing();
    expect(moveLayer(project, BOARD, nid("frame000000a"), nid("frame000000c"), "above")).toBe(true);
    undo.undo();
    expect(zOrder(project)).toEqual(["frame000000a", "frame000000b", "frame000000c"]);
    undo.destroy();
  });
});
