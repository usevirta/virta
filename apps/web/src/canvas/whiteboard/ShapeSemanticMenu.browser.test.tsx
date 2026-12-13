import { createSection, createShape, markWireframe, readZOrder } from "@virta/schema/ops";
import { BOARD } from "@virta/schema/ops/test-utils";
import { expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { renderWhiteboard } from "./whiteboard-test-utils";

const menuItem = (name: string) => page.getByRole("menuitem", { name, exact: true });
const choose = (name: string) => page.getByRole("menuitemcheckbox", { name, exact: true }).click();
async function openTypes() {
  const surface = document.querySelector(".sel")!;
  const origin = surface.getBoundingClientRect();
  surface.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: origin.left + 200,
      clientY: origin.top + 180,
    }),
  );
  await menuItem("Block type").hover();
}

it("sets and clears a block from every group and dims dormant labels", async () => {
  await page.viewport(1280, 800);
  const { project, selection } = await renderWhiteboard();
  const shape = createShape(project, BOARD, { shape: "rect", x: 100, y: 100, w: 220, h: 150 });
  const section = createSection(project, BOARD, { x: 30, y: 50, w: 420, h: 350, name: "Checkout" });
  markWireframe(project, BOARD, section.id, true);
  selection.set([shape.id]);
  const node = project.boards.at(BOARD)!.record("nodes")!.at(shape.id)!.y;
  const dormant = () => document.querySelector(".wb-semantic[data-dormant]")?.textContent;
  const label = () => document.querySelector(".wb-semantic")?.textContent;
  await expect.poll(() => document.querySelector(".wb-shape__outline")).toBeTruthy();
  for (const [group, item, type] of [
    ["Text and media", "Heading", "heading"],
    ["Controls", "Button", "button"],
    ["Content", "Card", "card"],
    ["Structure and navigation", "Navigation", "nav"],
  ] as const) {
    await openTypes();
    await menuItem(group).hover();
    await choose(item);
    expect(node.get("semantic")).toBe(type);
    await expect.poll(label).toBe(item);
    markWireframe(project, BOARD, section.id, false);
    await expect.poll(dormant).toBe(item);
    expect(node.get("semantic")).toBe(type);
    markWireframe(project, BOARD, section.id, true);
    await expect.poll(dormant).toBeUndefined();
    await expect.poll(label).toBe(item);
    await openTypes();
    await choose("None");
    expect(node.has("semantic")).toBe(false);
    await expect.poll(label).toBeUndefined();
  }
});

it("places the selected catalogue item with W in Focus", async () => {
  await page.viewport(1280, 800);
  const { project, tools } = await renderWhiteboard([], { mode: "focus", theme: "dark" });
  await page.getByRole("button", { name: "Wireframe block" }).click();
  await page.getByRole("button", { name: "Search", exact: true }).click();
  expect(tools.getSnapshot()).toBe("wire");
  expect(tools.getBlock()).toBe("search");
  tools.reset();
  await userEvent.keyboard("w");
  await expect.poll(() => tools.getSnapshot()).toBe("wire");
  const surface = document.querySelector('[data-tool-layer="whiteboard"]')!;
  const origin = surface.getBoundingClientRect();
  for (const type of ["pointerdown", "pointerup"])
    surface.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        pointerId: 1,
        button: 0,
        clientX: origin.left + 220,
        clientY: origin.top + 200,
      }),
    );
  await expect
    .poll(() => document.querySelector(".wb-semantic[data-dormant]")?.textContent)
    .toBe("Search");
  await expect.poll(() => readZOrder(project, BOARD)).toHaveLength(1);
  const id = readZOrder(project, BOARD)[0]!;
  expect(project.boards.at(BOARD)?.record("nodes")?.at(id)?.y.get("semantic")).toBe("search");
});

it("drops a palette block into a section at the canvas point", async () => {
  await page.viewport(1280, 800);
  const { project, selection } = await renderWhiteboard();
  const section = createSection(project, BOARD, { x: 50, y: 50, w: 500, h: 400, name: "Shop" });
  await page.getByRole("button", { name: "Wireframe block" }).click();
  const item = page.getByRole("button", { name: "Heading", exact: true });
  await expect.element(item).toHaveAttribute("draggable", "true");
  const dataTransfer = new DataTransfer();
  const canvas = document.querySelector(".cv")!;
  const bounds = canvas.getBoundingClientRect();
  const init = {
    bubbles: true,
    cancelable: true,
    dataTransfer,
    clientX: bounds.left + 300,
    clientY: bounds.top + 250,
  };
  item.element().dispatchEvent(new DragEvent("dragstart", init));
  for (const type of ["dragover", "drop"])
    expect(canvas.dispatchEvent(new DragEvent(type, init))).toBe(false);
  item.element().dispatchEvent(new DragEvent("dragend", init));
  const node = project.boards.at(BOARD)!.record("nodes")!.at(selection.getSnapshot()[0]!)!.y;
  expect(node.get("semantic")).toBe("heading");
  expect(node.get("parentId")).toBe(section.id);
  expect(Number(node.get("x")) + Number(node.get("w")) / 2).toBeCloseTo(300, 0);
});
