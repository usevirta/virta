import { NodeId } from "@virta/schema";
import { BOARD, frame, group, projectWith } from "@virta/schema/ops/test-utils";
import { describe, expect, it } from "vitest";
import {
  alignDeltas,
  alignNodes,
  distributeDeltas,
  distributeNodes,
  runAlignCommand,
  ALIGN_COMMANDS,
  type Placed,
} from "./align";

const id = (value: string) => NodeId.parse(value);
const item = (
  name: string,
  x: number,
  y: number,
  w: number,
  h: number,
  locked = false,
): Placed => ({
  id: id(name),
  rect: { x, y, w, h },
  locked,
});
const items = [
  item("frame0000001", 0, 0, 100, 50),
  item("frame0000002", 200, 40, 50, 100),
  item("frame0000003", 400, 10, 200, 20),
];
const at = (deltas: ReturnType<typeof alignDeltas>, name: string) => deltas.get(id(name));

describe("alignDeltas", () => {
  it("aligns left, center and right to the selection bounds", () => {
    expect(at(alignDeltas(items, "left"), "frame0000002")).toEqual({ x: -200, y: 0 });
    expect(at(alignDeltas(items, "left"), "frame0000001")).toBeUndefined();
    expect(at(alignDeltas(items, "center"), "frame0000001")).toEqual({ x: 250, y: 0 });
    expect(at(alignDeltas(items, "center"), "frame0000003")).toEqual({ x: -200, y: 0 });
    expect(at(alignDeltas(items, "right"), "frame0000001")).toEqual({ x: 500, y: 0 });
    expect(at(alignDeltas(items, "right"), "frame0000003")).toBeUndefined();
  });

  it("aligns top, middle and bottom to the selection bounds", () => {
    expect(at(alignDeltas(items, "top"), "frame0000002")).toEqual({ x: 0, y: -40 });
    expect(at(alignDeltas(items, "middle"), "frame0000001")).toEqual({ x: 0, y: 45 });
    expect(at(alignDeltas(items, "middle"), "frame0000002")).toEqual({ x: 0, y: -20 });
    expect(at(alignDeltas(items, "bottom"), "frame0000001")).toEqual({ x: 0, y: 90 });
    expect(at(alignDeltas(items, "bottom"), "frame0000003")).toEqual({ x: 0, y: 110 });
  });

  it("uses locked items for the bounds but never moves them", () => {
    const locked = [
      item("frame0000001", 0, 0, 100, 50, true),
      item("frame0000002", 200, 0, 50, 50),
    ];
    const deltas = alignDeltas(locked, "left");
    expect(deltas.has(id("frame0000001"))).toBe(false);
    expect(at(deltas, "frame0000002")).toEqual({ x: -200, y: 0 });
  });

  it("does nothing for fewer than two items", () => {
    expect(alignDeltas(items.slice(0, 1), "left").size).toBe(0);
  });
});

describe("distributeDeltas", () => {
  it("leaves equal horizontal gaps and keeps the outer items", () => {
    const row = [
      item("frame0000001", 0, 0, 100, 10),
      item("frame0000002", 120, 0, 50, 10),
      item("frame0000003", 400, 0, 100, 10),
    ];
    const deltas = distributeDeltas(row, "horizontal");
    expect(deltas.size).toBe(1);
    expect(at(deltas, "frame0000002")).toEqual({ x: 105, y: 0 });
  });

  it("orders by position, not by selection order, and handles the vertical axis", () => {
    const column = [
      item("frame0000003", 0, 300, 10, 100),
      item("frame0000001", 0, 0, 10, 100),
      item("frame0000002", 0, 110, 10, 50),
      item("frame0000004", 0, 200, 10, 50),
    ];
    const deltas = distributeDeltas(column, "vertical");
    expect(at(deltas, "frame0000002")).toEqual({ x: 0, y: 23.33 });
    expect(at(deltas, "frame0000004")).toEqual({ x: 0, y: 16.67 });
  });

  it("needs three movable items", () => {
    expect(distributeDeltas(items.slice(0, 2), "horizontal").size).toBe(0);
    const withLocked = [items[0], items[1], { ...items[2]!, locked: true }] as Placed[];
    expect(distributeDeltas(withLocked, "horizontal").size).toBe(0);
  });
});

describe("alignNodes and distributeNodes on the document", () => {
  const setup = () =>
    projectWith([
      frame("frame0000001", { x: 0, y: 0, w: 100, h: 50 }),
      frame("frame0000002", { x: 120, y: 40, w: 50, h: 100 }),
      frame("frame0000003", { x: 400, y: 10, w: 100, h: 20 }),
      frame("frame0000004", { x: 700, y: 0, w: 10, h: 10, locked: true }),
    ]);
  const pos = (project: ReturnType<typeof setup>, name: string) => {
    const node = project.boards.at(BOARD)?.record("nodes")?.at(id(name));
    return { x: node?.get("x"), y: node?.get("y") };
  };
  const ids = ["frame0000001", "frame0000002", "frame0000003"].map(id);

  it("aligns in one undoable transaction and skips locked nodes", () => {
    const project = setup();
    let transactions = 0;
    project.doc.on("afterTransaction", () => transactions++);
    const moved = alignNodes(project, BOARD, [...ids, id("frame0000004")], "left");
    expect(moved).toBe(2);
    expect(transactions).toBe(1);
    expect(pos(project, "frame0000002")).toEqual({ x: 0, y: 40 });
    expect(pos(project, "frame0000004")).toEqual({ x: 700, y: 0 });
  });

  it("distributes in one transaction", () => {
    const project = setup();
    expect(distributeNodes(project, BOARD, ids, "horizontal")).toBe(1);
    expect(pos(project, "frame0000002").x).toBe(225);
  });

  it("moves a group with its members and ignores members selected beside their group", () => {
    const project = projectWith([
      group("group0000001"),
      frame("frame0000001", { x: 0, y: 0, w: 10, h: 10 }),
      frame("frame0000002", { x: 100, y: 50, w: 10, h: 10, parentId: id("group0000001") }),
    ]);
    const moved = alignNodes(project, BOARD, [id("group0000001"), id("frame0000002")], "left");
    expect(moved).toBe(0);
  });

  it("runs the command table", () => {
    const project = setup();
    const command = ALIGN_COMMANDS.find((c) => c.combo === "alt+a");
    expect(command).toBeDefined();
    if (command) expect(runAlignCommand(project, BOARD, ids, command)).toBe(2);
    expect(ALIGN_COMMANDS).toHaveLength(8);
  });
});
