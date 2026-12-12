import { createComponent, newId } from "@virta/schema";
import { createSection, markWireframe } from "@virta/schema/ops";
import { BOARD } from "@virta/schema/ops/test-utils";
import { expect, it } from "vitest";
import { page } from "vitest/browser";
import { renderWhiteboard, TEST_PROJECT_ID } from "../../canvas/whiteboard/whiteboard-test-utils";
import { startComponentDrag } from "../../editor/visual/component-drag";

it("drops a project component and edits its variant on the board", async () => {
  await page.viewport(1440, 900);
  const { project } = await renderWhiteboard();
  const componentId = newId<"ComponentId">();
  createComponent(
    project,
    {
      id: componentId,
      name: "Button",
      tag: "app-btn",
      variants: [{ name: "size", values: ["sm", "lg"] }],
    },
    {},
    "user",
  );
  const section = createSection(project, BOARD, { x: 0, y: 0, w: 800, h: 600, name: "Cart" });
  markWireframe(project, BOARD, section.id, true);
  const root = document.querySelector(".cv")!;
  const { left, top } = root.getBoundingClientRect();
  const dataTransfer = new DataTransfer();
  startComponentDrag(dataTransfer, { projectId: TEST_PROJECT_ID, componentId });
  root.dispatchEvent(
    new DragEvent("drop", {
      dataTransfer,
      bubbles: true,
      cancelable: true,
      clientX: left + 220,
      clientY: top + 150,
    }),
  );
  const label = () => document.querySelector(".wb-component")?.textContent;
  await expect.poll(label).toBe("app-btn · size=sm");
  await page.getByRole("combobox", { name: "size", exact: true }).selectOptions("lg");
  await expect.poll(label).toBe("app-btn · size=lg");
  const nodes = project.boards.at(BOARD)!.record("nodes")!;
  expect(nodes.at(nodes.ids().find((id) => id !== section.id)!)!.y.get("component")).toEqual({
    libraryId: TEST_PROJECT_ID,
    componentId,
    attrs: { size: "lg" },
  });
});
