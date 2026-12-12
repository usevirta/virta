import {
  createShape,
  createSection,
  createConnector,
  markWireframe,
  setWireframeScreen,
  setShapeSemantic,
  adoptIntoSections,
} from "@virta/schema/ops";
import { BOARD } from "@virta/schema/ops/test-utils";
import { expect, it } from "vitest";
import { page } from "vitest/browser";
import { renderWhiteboard } from "../../canvas/whiteboard/whiteboard-test-utils";

it("shows a trigger only while the connector links different screens", async () => {
  await page.viewport(1440, 900);
  const { project, selection } = await renderWhiteboard();
  const section = createSection(project, BOARD, { x: 0, y: 0, w: 900, h: 600, name: "Cart" });
  markWireframe(project, BOARD, section.id, true);
  function shape(x: number, w: number) {
    const { id } = createShape(project, BOARD, { shape: "rect", x, y: 60, w, h: 300 });
    adoptIntoSections(project, BOARD, [id]);
    return id;
  }
  const source = shape(20, 350);
  const target = shape(450, 350);
  selection.set([source]);
  await page.getByRole("textbox", { name: "Screen key" }).fill("home");
  await page.getByRole("button", { name: "Mark as screen" }).click();
  const block = shape(50, 120);
  setShapeSemantic(project, BOARD, block, "button");
  const link = createConnector(project, BOARD, {
    start: { nodeId: block, x: 170, y: 100 },
    end: { nodeId: target, x: 450, y: 100 },
  });
  selection.set([link.id]);
  const trigger = page.getByRole("combobox", { name: "Trigger" });
  await expect.element(trigger).not.toBeInTheDocument();
  setWireframeScreen(project, BOARD, target, { key: "cart" });
  await expect.element(trigger).toHaveValue("click");
  await trigger.selectOptions("hover");
  await expect
    .poll(() => document.querySelector(".wb-connector[data-link]")?.textContent)
    .toContain("While hovering");
  setWireframeScreen(project, BOARD, target, null);
  await expect.element(trigger).not.toBeInTheDocument();
});
