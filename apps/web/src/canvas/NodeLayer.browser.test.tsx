import { NodeId } from "@virta/schema";
import { moveNode, createNode, deleteNodes, reorderNode } from "@virta/schema/ops";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { NodeLayer } from "./NodeLayer";
import { registerNodeRenderer, type NodeRendererProps } from "./nodes/registry";

const id = (value: string) => NodeId.parse(value);
const ids = () =>
  [...document.querySelectorAll<HTMLElement>("[data-node-id]")].map((el) => el.dataset["nodeId"]);

describe("NodeLayer", () => {
  const restore: (() => void)[] = [];
  afterEach(() => {
    for (const fn of restore.splice(0)) fn();
  });

  it("draws nodes in z-order at their board position and follows edits", async () => {
    const project = projectWith([
      frame("frame0000001", { x: 10, y: 20, name: "Home" }),
      frame("frame0000002", { x: 500, y: 0 }),
    ]);
    await render(<NodeLayer project={project} boardId={BOARD} />);
    expect(ids()).toEqual(["frame0000001", "frame0000002"]);
    const first = document.querySelector<HTMLElement>("[data-node-id=frame0000001]");
    expect(first?.style.left).toBe("10px");
    expect(first?.textContent).toContain("Home");

    reorderNode(project, BOARD, id("frame0000001"), "front");
    await expect.poll(ids).toEqual(["frame0000002", "frame0000001"]);

    createNode(project, BOARD, frame("frame0000003"));
    await expect.poll(ids).toHaveLength(3);
    deleteNodes(project, BOARD, [id("frame0000002")]);
    await expect.poll(ids).toEqual(["frame0000001", "frame0000003"]);
  });

  it("re-renders only the node that moved", async () => {
    const renders = new Map<string, number>();
    restore.push(
      registerNodeRenderer("frame", ({ id: nodeId }: NodeRendererProps) => {
        renders.set(nodeId, (renders.get(nodeId) ?? 0) + 1);
        return null;
      }),
    );
    const project = projectWith([frame("frame0000001"), frame("frame0000002")]);
    await render(<NodeLayer project={project} boardId={BOARD} />);
    const before = new Map(renders);
    moveNode(project, BOARD, id("frame0000001"), { x: 300, y: 300 });
    await expect
      .poll(() => document.querySelector<HTMLElement>("[data-node-id=frame0000001]")?.style.left)
      .toBe("300px");
    expect(renders.get("frame0000002")).toBe(before.get("frame0000002"));
    expect(renders.get("frame0000001")).toBeGreaterThan(before.get("frame0000001") ?? 0);
  });

  it("renders freehand strokes with their own renderer instead of a placeholder", async () => {
    const project = projectWith([
      {
        id: id("freehand0001"),
        type: "freehand",
        x: 0,
        y: 0,
        w: 50,
        h: 50,
        rotation: 0,
        locked: false,
        points: [0, 0, 50, 50],
        stroke: "#16191E",
        width: 3,
      },
    ]);
    await render(<NodeLayer project={project} boardId={BOARD} />);
    await expect
      .poll(() => document.querySelector('[data-node-type="freehand"] path'))
      .not.toBeNull();
    expect(document.querySelector("[data-placeholder-type]")).toBeNull();
  });
});
