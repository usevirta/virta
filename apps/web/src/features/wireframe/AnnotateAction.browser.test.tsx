import {
  createShape,
  createSection,
  createSticky,
  markWireframe,
  moveNodes,
  readZOrder,
  setShapeSemantic,
} from "@virta/schema/ops";
import { BOARD } from "@virta/schema/ops/test-utils";
import { it, expect } from "vitest";
import { page } from "vitest/browser";
import { renderWhiteboard } from "../../canvas/whiteboard/whiteboard-test-utils";

async function chooseAt(x: number, y: number, name: string) {
  const surface = document.querySelector(".sel")!;
  const origin = surface.getBoundingClientRect();
  surface.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: origin.left + x,
      clientY: origin.top + y,
    }),
  );
  await page.getByRole("menuitem", { name, exact: true }).click();
}

async function setup() {
  await page.viewport(1440, 900);
  const board = await renderWhiteboard();
  const { project } = board;
  const block = createShape(project, BOARD, { shape: "rect", x: 100, y: 100, w: 220, h: 150 });
  setShapeSemantic(project, BOARD, block.id, "button");
  const section = createSection(project, BOARD, { x: 30, y: 50, w: 800, h: 500, name: "Checkout" });
  markWireframe(project, BOARD, section.id, true);
  await expect.poll(() => document.querySelector(".wb-semantic")?.textContent).toBe("Button");
  return { ...board, block };
}

it("attaches a selected sticky, follows both endpoints and detaches from its menu", async () => {
  const { project, selection, block } = await setup();
  const note = createSticky(project, BOARD, {
    x: 500,
    y: 100,
    w: 220,
    h: 140,
    text: "Requires email",
  });
  selection.set([note.id]);
  await expect.poll(() => document.querySelector(".wb-sticky")).toBeTruthy();
  await chooseAt(200, 180, "Annotate");
  const path = () =>
    document.querySelector('.wb-annotation path[stroke-dasharray="2 7"]')?.getAttribute("d");
  await expect.poll(path).toBeTruthy();
  expect(document.querySelector(".wb-annotation__name")?.textContent).toBe("Button");
  for (const id of [block.id, note.id]) {
    const before = path();
    moveNodes(project, BOARD, [id], 20, 0);
    await expect.poll(path).not.toBe(before);
  }
  await chooseAt(580, 170, "Detach annotation");
  await expect.poll(path).toBeUndefined();
  expect(project.boards.at(BOARD)?.record("nodes")?.get(note.id)).toMatchObject({
    text: note.text,
  });
});

it("creates and edits a new annotation when no post-it is selected", async () => {
  const { project, selection, edits, block } = await setup();
  await chooseAt(200, 180, "Annotate");
  await expect.poll(() => readZOrder(project, BOARD)).toHaveLength(3);
  const note = selection.getSnapshot()[0]!;
  expect(project.boards.at(BOARD)?.record("nodes")?.get(note)).toMatchObject({
    type: "sticky",
    annotates: block.id,
  });
  await expect.poll(() => edits.getSnapshot()).toBe(note);
});
