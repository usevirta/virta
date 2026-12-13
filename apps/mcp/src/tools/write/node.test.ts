import { NodeId, type Node } from "@virta/schema";
import { createConnector, moveNodes } from "@virta/schema/ops";
import { BOARD, projectWith } from "@virta/schema/ops/test-utils";
import { describe, expect, it } from "vitest";
import { Text } from "yjs";
import { boardTop } from "../read/board";
import { updateBoardNode } from "./node";

const id = NodeId.parse("node00000001");
const base = { id, x: 0, y: 0, w: 50, h: 50, locked: false, rotation: 0 };
describe("board node patches", () => {
  it.each([
    [{ ...base, type: "sticky", text: "Before", color: "yellow" }, "text"],
    [
      {
        ...base,
        type: "connector",
        start: { x: 0, y: 0 },
        end: { x: 50, y: 50 },
        startCap: "none",
        endCap: "arrow",
        style: "straight",
        stroke: "black",
        dashed: false,
        label: "Before",
      },
      "label",
    ],
  ] as const satisfies readonly (readonly [Node, string])[])(
    "preserves the shared text of %o",
    (node, field) => {
      const root = projectWith([node]);
      const entry = root.boards.at(BOARD)?.record("nodes")?.at(id);
      const shared: unknown = entry?.y.get(field);
      expect(shared).toBeInstanceOf(Text);
      const origins: unknown[] = [];
      root.doc.on("update", (_update, origin) => origins.push(origin));
      updateBoardNode(root, BOARD, id, { [field]: "After" });
      expect(origins).toEqual(["agent"]);
      expect(entry?.y.get(field)).toBe(shared);
      expect((shared as Text).toJSON()).toBe("After");
    },
  );
  it("validates the entire patch before applying a field", () => {
    const root = projectWith([{ ...base, type: "sticky", text: "Before", color: "yellow" }]);
    expect(() => updateBoardNode(root, BOARD, id, { text: "Changed", w: -1 })).toThrow();
    expect(() => updateBoardNode(root, BOARD, id, { parentId: id })).toThrow();
    expect(root.boards.at(BOARD)?.record("nodes")?.get(id)).toMatchObject({
      text: "Before",
      w: 50,
    });
  });
});

it("reports live anchors, path, paint and label after a target moves", () => {
  const root = projectWith([{ ...base, type: "section", role: "default", fill: "#fff" }]);
  const connector = createConnector(root, BOARD, { start: { x: 0, y: 0 }, end: { x: 255, y: 25 } });
  updateBoardNode(root, BOARD, connector.id, {
    start: { nodeId: id, x: 0, y: 0, anchor: "right" },
    style: "curved",
    bend: { x: 0, y: 40 },
    label: "Approved",
    labelPosition: 0.5,
    startCap: "bar",
    endCap: "triangle",
    dashed: true,
  });
  moveNodes(root, BOARD, [id], 20, 0);
  const summary = boardTop(root, BOARD, 2).nodes.find((n) => n.id === connector.id);
  expect(summary).toMatchObject({
    start: { nodeId: id, x: 75, y: 25, anchor: "right" },
    label: "Approved",
    labelPosition: 0.5,

    startCap: "bar",
    endCap: "triangle",
    dashed: true,
  });
  expect(summary?.path).toMatch(/^M75 25 C.* 165 65 C.* 255 25$/);
  expect((summary?.labelPoint as { x: number }).x).toBeCloseTo(165);
  expect(() => updateBoardNode(root, BOARD, connector.id, { labelPosition: 2 })).toThrow();
  expect(() =>
    updateBoardNode(root, BOARD, connector.id, { end: { x: 10, y: 15, anchor: "left" } }),
  ).toThrow();
});
