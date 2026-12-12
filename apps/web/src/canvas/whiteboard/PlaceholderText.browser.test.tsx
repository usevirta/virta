import {
  createShape,
  createText,
  createSection,
  markWireframe,
  nodeText,
  setShapeSemantic,
  updateWireframe,
} from "@virta/schema/ops";
import { BOARD } from "@virta/schema/ops/test-utils";
import { expect, it } from "vitest";
import { page } from "vitest/browser";
import { renderWhiteboard } from "./whiteboard-test-utils";

it("highlights literal block and text tags and previews live sample data through the selection surface", async () => {
  await page.viewport(1440, 900);
  const { project } = await renderWhiteboard();
  const shape = createShape(project, BOARD, { shape: "rect", x: 100, y: 100, w: 400, h: 140 });
  const text = "Hello {{ user.name }}";
  nodeText(project, BOARD, shape.id)!.insert(0, text);
  setShapeSemantic(project, BOARD, shape.id, "heading");
  createText(project, BOARD, { x: 100, y: 280, w: 420, h: 60, text: "{{missing}} {{bad key}}" });
  const section = createSection(project, BOARD, { name: "Profile", x: 50, y: 50, w: 540, h: 360 });
  markWireframe(project, BOARD, section.id, true);
  updateWireframe(project, BOARD, section.id, { dataset: { user: { name: "Ada" } } });
  await expect
    .poll(() => Array.from(document.querySelectorAll(".wb-placeholder"), (el) => el.textContent))
    .toEqual(["{{ user.name }}", "{{missing}}"]);
  const mark = document.querySelector(".wb-placeholder[data-sample]")!;
  const rect = mark.getBoundingClientRect();
  document.querySelector(".sel")!.dispatchEvent(
    new PointerEvent("pointermove", {
      bubbles: true,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
    }),
  );
  await expect.element(page.getByRole("tooltip")).toHaveTextContent("Ada");
  updateWireframe(project, BOARD, section.id, { dataset: { "user.name": 0 } });
  await expect.element(page.getByRole("tooltip")).toHaveTextContent("0");
  expect(nodeText(project, BOARD, shape.id)?.toJSON()).toBe(text);
  markWireframe(project, BOARD, section.id, false);
  await expect.poll(() => document.querySelector(".wb-placeholder")).toBeNull();
});
