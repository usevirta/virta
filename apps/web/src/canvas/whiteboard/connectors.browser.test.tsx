import { DocId, NodeId, type Node, type ProjectDocAccessor } from "@virta/schema";
import {
  markWireframe,
  prepareProposal,
  planProposalSources,
  publishProposal,
  deleteNodes,
  readZOrder,
  setWhiteboardFields,
} from "@virta/schema/ops";
import { BOARD } from "@virta/schema/ops/test-utils";
import { beforeEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { renderWhiteboard } from "./whiteboard-test-utils";
import type { ToolId, ToolStore } from "../tools/tool-store";

const A = NodeId.parse("shape0000001");
const B = NodeId.parse("shape0000002");
const WIRE = NodeId.parse("wire00000001");

const shape = (id: NodeId, x: number, y: number): Node => ({
  id,
  type: "shape",
  shape: "rect",
  x,
  y,
  w: 200,
  h: 100,
  rotation: 0,
  locked: false,
  fill: "#E7E2FF",
  stroke: "#5B3DF5",
  strokeWidth: 3,
  radius: 18,
  text: "",
});

const connector = (patch: Partial<Record<string, unknown>> = {}): Node => ({
  id: WIRE,
  type: "connector",
  x: 314,
  y: 150,
  w: 272,
  h: 0,
  rotation: 0,
  locked: false,
  start: { nodeId: A, x: 314, y: 150 },
  end: { nodeId: B, x: 586, y: 150 },
  style: "straight",
  startCap: "none",
  endCap: "arrow",
  label: "",
  stroke: "#4B5563",
  dashed: false,
  ...patch,
});

const nodes = (project: ProjectDocAccessor) => project.boards.at(BOARD)?.record("nodes");
const fields = (project: ProjectDocAccessor, id: string) =>
  nodes(project)?.get(id as NodeId) as Record<string, unknown> | undefined;
const line = (id: string = WIRE) =>
  document.querySelector(`[data-node-id="${id}"] .wb-connector__line`)?.getAttribute("d") ?? null;

/** A pointer event on the element at a point of the viewport, relative to its top left corner. */
function pointer(selector: string, type: string, x: number, y: number, altKey = false) {
  const target = document.querySelector(selector) as HTMLElement;
  const rect = (document.querySelector(".cv") as HTMLElement).getBoundingClientRect();
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      altKey,
      button: 0,
      clientX: rect.left + x,
      clientY: rect.top + y,
    }),
  );
}

function drag(selector: string, from: [number, number], to: [number, number]) {
  pointer(selector, "pointerdown", ...from);
  pointer(
    selector,
    "pointermove",
    from[0] + (to[0] - from[0]) / 2,
    from[1] + (to[1] - from[1]) / 2,
  );
  pointer(selector, "pointermove", ...to);
  pointer(selector, "pointerup", ...to);
}

async function pick(tools: ToolStore, tool: ToolId) {
  tools.set(tool);
  await expect
    .poll(() => document.querySelector("[data-tool-layer=whiteboard].ftl--active"))
    .not.toBeNull();
}

beforeEach(async () => {
  await page.viewport(1440, 900);
});

describe("connector tool", () => {
  it("draws a connector from one node to another, both ends attached", async () => {
    const { project, tools, selection } = await renderWhiteboard([
      shape(A, 100, 100),
      shape(B, 600, 100),
    ]);
    await pick(tools, "connector");
    drag("[data-tool-layer=whiteboard]", [200, 150], [700, 150]);
    await expect.poll(() => readZOrder(project, BOARD).length).toBe(3);
    const id = readZOrder(project, BOARD)[2] as string;
    expect(fields(project, id)).toMatchObject({
      type: "connector",
      start: { nodeId: A, x: 305, y: 150 },
      end: { nodeId: B, x: 595, y: 150 },
      endCap: "arrow",
    });
    expect(tools.getSnapshot()).toBe("select");
    expect(selection.getSnapshot()).toEqual([id]);
    await expect.poll(() => line(id)).toBe("M305 150 L595 150");
    // An arrowhead at the end, and the selected line with two end handles instead of a box.
    expect(document.querySelectorAll(`[data-node-id="${id}"] .wb-connector__cap`)).toHaveLength(1);
    expect(document.querySelectorAll(".wb-conn-handle")).toHaveLength(2);
    expect(document.querySelector("[data-testid=transform-handles]")).toBeNull();
  });

  it("leaves free ends on the board and ignores a click", async () => {
    const { project, tools } = await renderWhiteboard();
    await pick(tools, "connector");
    drag("[data-tool-layer=whiteboard]", [100, 600], [100, 603]);
    expect(readZOrder(project, BOARD)).toEqual([]);
    expect(tools.getSnapshot()).toBe("connector");
    drag("[data-tool-layer=whiteboard]", [100, 600], [400, 700]);
    await expect.poll(() => readZOrder(project, BOARD).length).toBe(1);
    const id = readZOrder(project, BOARD)[0] as string;
    expect(fields(project, id)).toMatchObject({
      start: { x: 100, y: 600 },
      end: { x: 400, y: 700 },
    });
  });
});

describe("attached connectors", () => {
  it("follow a node while it is dragged and after the move", async () => {
    const { project } = await renderWhiteboard([
      shape(A, 100, 100),
      shape(B, 600, 100),
      connector(),
    ]);
    await expect.poll(() => line()).toBe("M305 150 L595 150");
    pointer(".sel", "pointerdown", 700, 150);
    pointer(".sel", "pointermove", 700, 300);
    pointer(".sel", "pointermove", 700, 400);
    // Live while the pointer is down: B is shown 250 lower, nothing is written yet.
    await expect.poll(() => line()).toBe("M295.8 200.4 L604.2 349.6");
    expect(fields(project, B)).toMatchObject({ y: 100 });
    pointer(".sel", "pointerup", 700, 400);
    await expect.poll(() => fields(project, B)).toMatchObject({ y: 350 });
    await expect.poll(() => line()).toBe("M295.8 200.4 L604.2 349.6");
  });

  it("detach the end at its last position when the node is deleted", async () => {
    const { project } = await renderWhiteboard([
      shape(A, 100, 100),
      shape(B, 600, 100),
      connector(),
    ]);
    deleteNodes(project, BOARD, [B]);
    await expect.poll(() => fields(project, WIRE)).toMatchObject({ end: { x: 595, y: 150 } });
    expect(fields(project, WIRE)?.end).not.toHaveProperty("nodeId");
    await expect.poll(() => line()).toBe("M305 150 L595 150");
  });

  it("re-attach or free an end dragged by its handle", async () => {
    const { project, selection } = await renderWhiteboard([
      shape(A, 100, 100),
      shape(B, 600, 100),
      shape(NodeId.parse("shape0000003"), 600, 500),
      connector(),
    ]);
    selection.set([WIRE]);
    await expect.poll(() => document.querySelectorAll(".wb-conn-handle")).toHaveLength(2);
    drag(".wb-conn-handle[data-end=end]", [595, 150], [700, 550]);
    await expect
      .poll(() => fields(project, WIRE))
      .toMatchObject({ end: { nodeId: "shape0000003" } });
    drag(".wb-conn-handle[data-end=end]", [595, 150], [1000, 800]);
    // The handle sits on the end as drawn now; dragging from anywhere on it moves it.
    await expect.poll(() => fields(project, WIRE)).toMatchObject({ end: { x: 1000, y: 800 } });
    expect(fields(project, WIRE)?.end).not.toHaveProperty("nodeId");
  });

  it("never attach the dragged end to the node the other end is on", async () => {
    const { project, selection } = await renderWhiteboard([
      shape(A, 100, 100),
      shape(B, 600, 100),
      connector(),
    ]);
    selection.set([WIRE]);
    await expect.poll(() => document.querySelectorAll(".wb-conn-handle")).toHaveLength(2);
    drag(".wb-conn-handle[data-end=end]", [595, 150], [250, 160]);
    await expect.poll(() => fields(project, WIRE)).toMatchObject({ end: { x: 250, y: 160 } });
    expect(fields(project, WIRE)?.end).not.toHaveProperty("nodeId");
    expect(fields(project, WIRE)?.start).toMatchObject({ nodeId: A });
  });

  it("are picked near their line, not anywhere in their box", async () => {
    const { selection } = await renderWhiteboard([
      connector({
        start: { x: 100, y: 600 },
        end: { x: 500, y: 800 },
        x: 100,
        y: 600,
        w: 400,
        h: 200,
      }),
    ]);
    pointer(".sel", "pointerdown", 450, 620);
    pointer(".sel", "pointerup", 450, 620);
    expect(selection.getSnapshot()).toEqual([]);
    pointer(".sel", "pointerdown", 300, 705);
    pointer(".sel", "pointerup", 300, 705);
    expect(selection.getSnapshot()).toEqual([WIRE]);
  });
  it("are picked on their new route after a style change", async () => {
    const { project, selection } = await renderWhiteboard([
      connector({
        start: { x: 100, y: 600 },
        end: { x: 500, y: 800 },
        x: 100,
        y: 600,
        w: 400,
        h: 200,
      }),
    ]);
    // On the straight line: picked (and its route is now known to hit testing).
    pointer(".sel", "pointerdown", 200, 650);
    pointer(".sel", "pointerup", 200, 650);
    expect(selection.getSnapshot()).toEqual([WIRE]);
    selection.set([]);
    setWhiteboardFields(project, BOARD, WIRE, { style: "curved" });
    await expect.poll(() => line()).toMatch(/^M100 600 C/);
    // The old straight line no longer hits; the curve does.
    pointer(".sel", "pointerdown", 200, 650);
    pointer(".sel", "pointerup", 200, 650);
    expect(selection.getSnapshot()).toEqual([]);
    pointer(".sel", "pointerdown", 193, 621);
    pointer(".sel", "pointerup", 193, 621);
    expect(selection.getSnapshot()).toEqual([WIRE]);
  });
});

describe("connector properties", () => {
  it("change style, caps, dashes and label from the inspector", async () => {
    const { project, selection } = await renderWhiteboard([
      shape(A, 100, 100),
      shape(B, 700, 300),
      connector(),
    ]);
    selection.set([WIRE]);
    await page.getByRole("radio", { name: "Elbow" }).click();
    await expect.poll(() => fields(project, WIRE)).toMatchObject({ style: "elbow" });
    // Out of A's right side, one vertical step half way, into B's left side.
    await expect.poll(() => line()).toBe("M305 150 L500 150 L500 350 L695 350");
    await page
      .getByRole("radiogroup", { name: "Start" })
      .getByRole("radio", { name: "Dot" })
      .click();
    await expect.poll(() => document.querySelector(".wb-connector__dot")).not.toBeNull();
    await page.getByRole("switch", { name: "Dashed" }).click();
    await expect
      .poll(() => document.querySelector(".wb-connector__line")?.getAttribute("stroke-dasharray"))
      .toBe("14 10");
    await page.getByRole("textbox", { name: "Label" }).click();
    await userEvent.keyboard("if yes");
    // Drawn on the line, and again above the selected line.
    await expect
      .poll(
        () => document.querySelector(`[data-node-id="${WIRE}"] .wb-connector__label`)?.textContent,
      )
      .toBe("if yes");
    expect(fields(project, WIRE)).toMatchObject({ label: "if yes" });
  });
});

it("shows a proposal pill and frame badge and follows section movement", async () => {
  const { project } = await renderWhiteboard([
    {
      id: A,
      type: "section",
      role: "default",
      x: 40,
      y: 150,
      w: 220,
      h: 200,
      locked: false,
      rotation: 0,
      fill: "#fff",
    },
  ]);
  markWireframe(project, BOARD, A, true);
  const ready = prepareProposal(project, {
    sectionId: A,
    mode: "side-by-side",
    pages: [{ screenKey: "main", html: "<p>Test</p>", css: "" }],
  });
  if (ready.status !== "ready") throw new Error("Missing proposal");
  const sources = planProposalSources(ready, new Map());
  publishProposal(
    project,
    ready,
    sources,
    new Map([["main", DocId.parse(crypto.randomUUID())]]),
    "user",
  );
  await expect.element(page.getByText("Proposal A", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("img", { name: "Proposal A" })).toBeVisible();
  const wire = () => document.querySelector("[data-proposal] .wb-connector__line");
  expect(wire()?.getAttribute("stroke-dasharray")).toBe("22 14");
  const before = wire()?.getAttribute("d");
  nodes(project)?.at(A)?.set("y", 320, "user");
  await expect.poll(() => wire()?.getAttribute("d")).not.toBe(before);
});

describe("magnetic connector interactions", () => {
  const surface = "[data-tool-layer=whiteboard]";
  it("snaps before entering the target, then follows its pinned side", async () => {
    const { project, tools } = await renderWhiteboard([shape(A, 100, 100), shape(B, 600, 100)]);
    await pick(tools, "connector");
    pointer(surface, "pointerdown", 300, 150);
    pointer(surface, "pointermove", 587, 146);
    await expect
      .poll(() => document.querySelectorAll(".wb-conn-target [data-anchor]").length)
      .toBe(8);
    pointer(surface, "pointerup", 587, 146);
    const id = readZOrder(project, BOARD)[2]!;
    expect(fields(project, id)).toMatchObject({
      start: { anchor: "right" },
      end: { nodeId: B, anchor: "left", x: 595, y: 150 },
    });
    nodes(project)?.at(B)?.set("y", 250, "user");
    await expect.poll(() => line(id)).toBe("M305 150 L595 300");
    await expect
      .poll(() => document.querySelectorAll('.wb-conn-handle[data-bound="true"]').length)
      .toBe(2);
  });
  it("binds off midpoint with Option and drags the label along the path", async () => {
    const { project, tools } = await renderWhiteboard([shape(A, 100, 100), shape(B, 600, 100)]);
    await pick(tools, "connector");
    pointer(surface, "pointerdown", 300, 150);
    pointer(surface, "pointermove", 600, 125, true);
    pointer(surface, "pointerup", 600, 125, true);
    const id = readZOrder(project, BOARD)[2]!;
    expect(fields(project, id)).toMatchObject({
      end: { anchor: { x: 0, y: 0.25 }, x: 595, y: 125 },
    });
    await expect.poll(() => line(id)).toBe("M305 150 L595 125");
    pointer(".sel", "dblclick", 450, 138);
    await expect.element(page.getByRole("textbox", { name: "Edit text" })).toHaveFocus();
    await userEvent.keyboard("Approved{Enter}");
    await expect.poll(() => fields(project, id)?.label).toBe("Approved");
    drag(".wb-conn-label-drag span", [450, 138], [525, 131]);
    await expect.poll(() => fields(project, id)?.labelPosition).toBeCloseTo(0.76, 2);
    await page.getByRole("radio", { name: "Curved" }).click();
    await expect.poll(() => line(id)).toContain(" C");
    drag('.wb-conn-handle[data-end="middle"]', [450, 138], [450, 238]);
    await expect.poll(() => line(id)?.split(" C").length).toBe(3);
  });
  it("connects two successive clicks and cycles the route by keyboard", async () => {
    const { project, tools } = await renderWhiteboard([shape(A, 100, 100), shape(B, 600, 100)]);
    await pick(tools, "connector");
    drag(surface, [200, 150], [200, 150]);
    drag(surface, [700, 150], [700, 150]);
    const id = readZOrder(project, BOARD)[2]!;
    await expect.poll(() => line(id)).toBe("M305 150 L595 150");
    await userEvent.keyboard("{Shift>}x{/Shift}");
    await expect.poll(() => fields(project, id)?.style).toBe("elbow");
    drag('.wb-conn-handle[data-end="middle"]', [450, 150], [450, 220]);
    await expect.poll(() => line(id)).toContain(" 220");
  });
});

it("clicks a plus for a connected copy and drags one to a different target", async () => {
  const { project } = await renderWhiteboard([shape(A, 100, 100), shape(B, 600, 100)]);
  const plus = '.wb-connect-plus[data-side="bottom"]';
  pointer(".sel", "pointermove", 200, 150);
  await expect.poll(() => document.querySelector(plus)).not.toBeNull();
  pointer(plus, "pointerdown", 200, 200);
  pointer(plus, "pointerup", 200, 200);
  const order = readZOrder(project, BOARD);
  expect(order).toHaveLength(4);
  expect(fields(project, order[3]!)).toMatchObject({
    start: { nodeId: A, anchor: "bottom" },
    end: { nodeId: order[2], anchor: "top" },
  });
  pointer(".sel", "pointermove", 200, 150);
  const right = '.wb-connect-plus[data-side="right"]';
  await expect.poll(() => document.querySelector(right)).not.toBeNull();
  drag(right, [300, 150], [590, 150]);
  expect(fields(project, readZOrder(project, BOARD)[4]!)).toMatchObject({
    start: { nodeId: A, anchor: "right" },
    end: { nodeId: B, anchor: "left" },
  });
});
