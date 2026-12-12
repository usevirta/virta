import { createShape, createSection, markWireframe } from "@virta/schema/ops";
import { BOARD } from "@virta/schema/ops/test-utils";
import { it, expect } from "vitest";
import { page, userEvent } from "vitest/browser";
import { renderWhiteboard } from "../../canvas/whiteboard/whiteboard-test-utils";

it("edits grid properties, clears grid-only fields and shows a single repeated shape", async () => {
  await page.viewport(1440, 900);
  const { project, selection } = await renderWhiteboard();
  const shape = createShape(project, BOARD, { shape: "rect", x: 100, y: 100, w: 320, h: 180 });
  const section = createSection(project, BOARD, { name: "Store", x: 20, y: 20, w: 800, h: 600 });
  markWireframe(project, BOARD, section.id, true);
  selection.set([shape.id]);
  const layout = page.getByRole("combobox", { name: "Layout", exact: true });
  await page.getByRole("button", { name: "More repetitions" }).click();
  await expect.poll(() => document.querySelector(".wb-repeat")?.textContent).toBe("×2");
  await page.getByRole("button", { name: "Fewer repetitions" }).click();
  await expect.poll(() => document.querySelector(".wb-repeat")).toBeNull();
  await layout.selectOptions("grid");
  for (const [name, value] of [
    ["Columns", "3"],
    ["Gap", "16"],
    ["Repeat", "6"],
  ] as const) {
    await page.getByRole("textbox", { name, exact: true }).fill(value);
    await userEvent.keyboard("{Enter}");
  }
  await expect
    .poll(() => document.querySelector(".wb-layout")?.textContent)
    .toBe("grid 3 cols · gap 16");
  await layout.selectOptions("row");
  const node = project.boards.at(BOARD)!.record("nodes")!.at(shape.id)!.y;
  expect(node.get("layout")).toEqual({ kind: "row", gap: 16 });
  await expect.poll(() => document.querySelector(".wb-layout")?.textContent).toBe("row · gap 16");
  await expect.poll(() => document.querySelector(".wb-repeat")?.textContent).toBe("×6");
  expect(document.querySelectorAll(".wb-shape__outline")).toHaveLength(1);
  markWireframe(project, BOARD, section.id, false);
  await expect.poll(() => document.querySelector(".wb-repeat")).toBeNull();
});
