import { describe, expect, it } from "vitest";
import { NodeId, StartId, transactionOrigin } from "../index";
import {
  createNode,
  deleteNodes,
  DUPLICATE_OFFSET,
  duplicateNodes,
  groupNodes,
  ungroupNodes,
  moveNode,
  moveNodes,
  reorderNode,
  resizeNode,
  rotateNode,
} from "./node-ops";
import { BOARD, emptyProject, flow, frame, group, projectWith } from "./node-test-utils";
import { readZOrder } from "./z-order";
import type * as Y from "yjs";

const id = (value: string) => NodeId.parse(value);
const zOrder = (project: ReturnType<typeof emptyProject>) => readZOrder(project, BOARD);
const node = (project: ReturnType<typeof emptyProject>, nodeId: string) =>
  project.boards.at(BOARD)?.record("nodes")?.get(id(nodeId));

describe("createNode", () => {
  it("adds a validated node on top of the z-order in one user transaction", () => {
    const project = emptyProject();
    const origins: unknown[] = [];
    project.doc.on("afterTransaction", (tx: Y.Transaction) => origins.push(transactionOrigin(tx)));

    createNode(project, BOARD, frame("frame0000001"));
    createNode(project, BOARD, frame("frame0000002"));

    expect(zOrder(project)).toEqual(["frame0000001", "frame0000002"]);
    expect(node(project, "frame0000002")?.type).toBe("frame");
    expect(origins).toEqual(["user", "user"]);
  });

  it("rejects a node that does not match the schema", () => {
    const project = emptyProject();
    expect(() => createNode(project, BOARD, { ...frame("frame0000001"), w: -1 })).toThrow();
    expect(zOrder(project)).toEqual([]);
  });
});

describe("moveNode", () => {
  it("moves a node to a position", () => {
    const project = projectWith([frame("frame0000001", { x: 10, y: 20 })]);
    expect(moveNode(project, BOARD, id("frame0000001"), { x: 100, y: 200 })).toBe(true);
    expect(node(project, "frame0000001")).toMatchObject({ x: 100, y: 200, w: 400, h: 300 });
  });

  it("does not move a layout-locked node", () => {
    const project = projectWith([frame("frame0000001", { x: 10, y: 20, locked: true })]);
    expect(moveNode(project, BOARD, id("frame0000001"), { x: 100, y: 200 })).toBe(false);
    expect(node(project, "frame0000001")).toMatchObject({ x: 10, y: 20 });
  });

  it("moves descendants with their parent, and refuses when one of them is locked", () => {
    const child = { ...group("group0000002", "group0000001"), x: 5, y: 5 };
    const project = projectWith([group("group0000001"), child]);
    expect(moveNodes(project, BOARD, [id("group0000001")], 10, 10)).toEqual(["group0000001"]);
    expect(node(project, "group0000002")).toMatchObject({ x: 15, y: 15 });

    const locked = projectWith([group("group0000001"), { ...child, locked: true }]);
    expect(moveNodes(locked, BOARD, [id("group0000001")], 10, 10)).toEqual([]);
    expect(node(locked, "group0000001")).toMatchObject({ x: 0, y: 0 });
  });

  it("moves a multi-selection in one transaction and skips locked nodes", () => {
    const project = projectWith([
      frame("frame0000001"),
      frame("frame0000002", { locked: true }),
      frame("frame0000003"),
    ]);
    let transactions = 0;
    project.doc.on("afterTransaction", () => transactions++);
    const moved = moveNodes(
      project,
      BOARD,
      [id("frame0000001"), id("frame0000002"), id("frame0000003")],
      7,
      -3,
    );
    expect(moved).toEqual(["frame0000001", "frame0000003"]);
    expect(transactions).toBe(1);
    expect(node(project, "frame0000002")).toMatchObject({ x: 0, y: 0 });
  });

  it("ignores missing nodes and non-finite deltas", () => {
    const project = projectWith([frame("frame0000001")]);
    expect(moveNode(project, BOARD, id("missing00000"), { x: 1, y: 1 })).toBe(false);
    expect(moveNodes(project, BOARD, [id("frame0000001")], Number.NaN, 0)).toEqual([]);
  });
});

describe("resizeNode", () => {
  it("sets position and size, clamping the size at zero", () => {
    const project = projectWith([frame("frame0000001")]);
    expect(resizeNode(project, BOARD, id("frame0000001"), { x: -10, y: 5, w: 500, h: -4 })).toBe(
      true,
    );
    expect(node(project, "frame0000001")).toMatchObject({ x: -10, y: 5, w: 500, h: 0 });
  });

  it("does not resize a locked node or accept non-finite values", () => {
    const project = projectWith([frame("frame0000001", { locked: true }), frame("frame0000002")]);
    expect(resizeNode(project, BOARD, id("frame0000001"), { x: 0, y: 0, w: 1, h: 1 })).toBe(false);
    expect(resizeNode(project, BOARD, id("frame0000002"), { x: 0, y: 0, w: Infinity, h: 1 })).toBe(
      false,
    );
    expect(node(project, "frame0000001")).toMatchObject({ w: 400, h: 300 });
    expect(node(project, "frame0000002")).toMatchObject({ w: 400, h: 300 });
  });
});

describe("rotateNode", () => {
  it("sets the rotation unless the node is locked", () => {
    const project = projectWith([frame("frame0000001"), frame("frame0000002", { locked: true })]);
    expect(rotateNode(project, BOARD, id("frame0000001"), 45)).toBe(true);
    expect(rotateNode(project, BOARD, id("frame0000002"), 45)).toBe(false);
    expect(node(project, "frame0000001")?.rotation).toBe(45);
    expect(node(project, "frame0000002")?.rotation).toBe(0);
  });
});

describe("deleteNodes", () => {
  it("removes the node with descendants, its flows, starting points and z-order entries", () => {
    const project = projectWith([
      frame("frame0000001"),
      frame("frame0000002"),
      group("group0000001"),
      group("group0000002", "group0000001"),
    ]);
    const board = project.boards.at(BOARD);
    board
      ?.record("flows")
      ?.set(
        flow("flow00000001", "frame0000001", "frame0000002").id,
        flow("flow00000001", "frame0000001", "frame0000002"),
        "system",
      );
    board
      ?.record("flows")
      ?.set(
        flow("flow00000002", "frame0000002", "frame0000001").id,
        flow("flow00000002", "frame0000002", "frame0000001"),
        "system",
      );
    board
      ?.record("startingPoints")
      ?.set(
        StartId.parse("start0000001"),
        { id: StartId.parse("start0000001"), name: "Start", frameId: id("frame0000001") },
        "system",
      );

    const removed = deleteNodes(project, BOARD, [id("frame0000001"), id("group0000001")]);

    expect(removed.sort()).toEqual(["frame0000001", "group0000001", "group0000002"]);
    expect(zOrder(project)).toEqual(["frame0000002"]);
    expect(board?.record("flows")?.ids()).toEqual([]);
    expect(board?.record("startingPoints")?.ids()).toEqual([]);
    expect(board?.record("nodes")?.ids()).toEqual(["frame0000002"]);
  });

  it("keeps locked nodes", () => {
    const project = projectWith([frame("frame0000001", { locked: true })]);
    expect(deleteNodes(project, BOARD, [id("frame0000001")])).toEqual([]);
    expect(zOrder(project)).toEqual(["frame0000001"]);
  });
});

describe("reorderNode", () => {
  const abc = () =>
    projectWith([frame("frame0000001"), frame("frame0000002"), frame("frame0000003")]);

  it("brings a node forward and sends it backward by one", () => {
    const project = abc();
    expect(reorderNode(project, BOARD, id("frame0000001"), "forward")).toBe(true);
    expect(zOrder(project)).toEqual(["frame0000002", "frame0000001", "frame0000003"]);
    expect(reorderNode(project, BOARD, id("frame0000001"), "backward")).toBe(true);
    expect(zOrder(project)).toEqual(["frame0000001", "frame0000002", "frame0000003"]);
  });

  it("brings a node to the front and sends it to the back", () => {
    const project = abc();
    expect(reorderNode(project, BOARD, id("frame0000001"), "front")).toBe(true);
    expect(zOrder(project)).toEqual(["frame0000002", "frame0000003", "frame0000001"]);
    expect(reorderNode(project, BOARD, id("frame0000001"), "back")).toBe(true);
    expect(zOrder(project)).toEqual(["frame0000001", "frame0000002", "frame0000003"]);
  });

  it("reports no change at the ends, and for unknown nodes", () => {
    const project = abc();
    expect(reorderNode(project, BOARD, id("frame0000003"), "forward")).toBe(false);
    expect(reorderNode(project, BOARD, id("frame0000001"), "back")).toBe(false);
    expect(reorderNode(project, BOARD, id("missing00000"), "front")).toBe(false);
  });

  it("still reorders a layout-locked node", () => {
    const project = projectWith([frame("frame0000001", { locked: true }), frame("frame0000002")]);
    expect(reorderNode(project, BOARD, id("frame0000001"), "front")).toBe(true);
    expect(zOrder(project)).toEqual(["frame0000002", "frame0000001"]);
  });
});

describe("duplicateNodes", () => {
  it("copies a node with an offset, keeping its name and fields, on top of the z-order", () => {
    const project = projectWith([
      frame("frame0000001", { x: 10, y: 20, name: "Checkout" }),
      frame("frame0000002"),
    ]);
    const [copy] = duplicateNodes(project, BOARD, [id("frame0000001")]);
    expect(copy).toBeDefined();
    const made = node(project, copy ?? "");
    expect(made).toMatchObject({
      type: "frame",
      name: "Checkout",
      x: 10 + DUPLICATE_OFFSET.x,
      y: 20 + DUPLICATE_OFFSET.y,
      w: 400,
      h: 300,
    });
    expect(copy).not.toBe("frame0000001");
    expect(zOrder(project)).toEqual(["frame0000001", "frame0000002", copy]);
    expect(node(project, "frame0000001")).toMatchObject({ x: 10, y: 20 });
  });

  it("is one undo step and does not record the original", () => {
    const project = projectWith([frame("frame0000001"), frame("frame0000002")]);
    const origins: unknown[] = [];
    project.doc.on("afterTransaction", (tx: Y.Transaction) => origins.push(transactionOrigin(tx)));
    expect(duplicateNodes(project, BOARD, [id("frame0000001"), id("frame0000002")])).toHaveLength(
      2,
    );
    expect(origins).toEqual(["user"]);
  });

  it("copies descendants with the parent link remapped to the copy", () => {
    const child = { ...group("group0000002", "group0000001"), x: 5, y: 5 };
    const project = projectWith([group("group0000001"), child]);
    const [copy] = duplicateNodes(project, BOARD, [id("group0000001")]);
    const ids = zOrder(project) ?? [];
    expect(ids).toHaveLength(4);
    const copiedChild = ids.find((nodeId) => node(project, nodeId)?.parentId === copy);
    expect(copiedChild).toBeDefined();
    expect(node(project, copiedChild ?? "")).toMatchObject({ x: 15, y: 15 });
    expect(node(project, "group0000002")?.parentId).toBe("group0000001");
  });

  it("does not copy a node twice when its ancestor is selected too", () => {
    const project = projectWith([group("group0000001"), group("group0000002", "group0000001")]);
    const copies = duplicateNodes(project, BOARD, [id("group0000001"), id("group0000002")]);
    expect(copies).toHaveLength(1);
    expect(zOrder(project)).toHaveLength(4);
  });

  it("ignores ids that are not on the board", () => {
    const project = projectWith([frame("frame0000001")]);
    expect(duplicateNodes(project, BOARD, [id("missing00001")])).toEqual([]);
    expect(zOrder(project)).toEqual(["frame0000001"]);
  });
});

describe("groupNodes", () => {
  it("wraps the nodes in a group sized to their bounds, below the lowest member", () => {
    const project = projectWith([
      frame("frame0000001", { x: 0, y: 0, w: 100, h: 50 }),
      frame("frame0000002", { x: 200, y: 100, w: 100, h: 50 }),
      frame("frame0000003"),
    ]);
    const groupId = groupNodes(project, BOARD, [id("frame0000001"), id("frame0000002")]);
    expect(groupId).not.toBeNull();
    expect(node(project, groupId ?? "")).toMatchObject({
      type: "group",
      x: 0,
      y: 0,
      w: 300,
      h: 150,
    });
    expect(node(project, "frame0000001")?.parentId).toBe(groupId);
    expect(node(project, "frame0000002")?.parentId).toBe(groupId);
    expect(node(project, "frame0000003")?.parentId).toBeUndefined();
    expect(zOrder(project)).toEqual([groupId, "frame0000001", "frame0000002", "frame0000003"]);
  });

  it("leaves locked nodes out and returns null when nothing can be grouped", () => {
    const project = projectWith([frame("frame0000001", { locked: true }), frame("frame0000002")]);
    const groupId = groupNodes(project, BOARD, [id("frame0000001"), id("frame0000002")]);
    expect(node(project, "frame0000001")?.parentId).toBeUndefined();
    expect(node(project, "frame0000002")?.parentId).toBe(groupId);
    expect(groupNodes(project, BOARD, [id("frame0000001")])).toBeNull();
  });

  it("nests the new group in the parent of the grouped nodes", () => {
    const inner = { ...frame("frame0000002"), parentId: id("group0000001") };
    const project = projectWith([group("group0000001"), inner]);
    const groupId = groupNodes(project, BOARD, [id("frame0000002")]);
    expect(node(project, groupId ?? "")?.parentId).toBe("group0000001");
  });
});

describe("ungroupNodes", () => {
  it("moves the children up and removes the group in one step", () => {
    const project = projectWith([frame("frame0000001"), frame("frame0000002")]);
    const groupId = groupNodes(project, BOARD, [id("frame0000001"), id("frame0000002")]);
    const origins: unknown[] = [];
    project.doc.on("afterTransaction", (tx: Y.Transaction) => origins.push(transactionOrigin(tx)));
    const freed = ungroupNodes(project, BOARD, [id(groupId ?? "")]);
    expect(freed.sort()).toEqual(["frame0000001", "frame0000002"]);
    expect(node(project, groupId ?? "")).toBeUndefined();
    expect(node(project, "frame0000001")?.parentId).toBeUndefined();
    expect(zOrder(project)).toEqual(["frame0000001", "frame0000002"]);
    expect(origins).toEqual(["user"]);
  });

  it("hands the children to the group's own parent and ignores non-groups", () => {
    const project = projectWith([
      group("group0000001"),
      group("group0000002", "group0000001"),
      { ...frame("frame0000003"), parentId: id("group0000002") },
    ]);
    expect(ungroupNodes(project, BOARD, [id("frame0000003")])).toEqual([]);
    expect(ungroupNodes(project, BOARD, [id("group0000002")])).toEqual(["frame0000003"]);
    expect(node(project, "frame0000003")?.parentId).toBe("group0000001");
  });
});
