import { addBreakpoint, readZOrder, sectionScreens, setDefaultBreakpoint } from "@virta/schema/ops";
import { BOARD, MOBILE } from "@virta/schema/ops/test-utils";
import { expect, it } from "vitest";
import { page } from "vitest/browser";
import { renderWhiteboard } from "../../canvas/whiteboard/whiteboard-test-utils";

const menu = () => page.getByRole("menuitem", { name: "New wireframe from template" });
it("inserts fresh checkout trees at the viewport center using the current project default", async () => {
  await page.viewport(1440, 900);
  const { project, selection, camera } = await renderWhiteboard([], {
    mode: "focus",
    theme: "dark",
    camera: { x: 50, y: -25, zoom: 0.5 },
  });
  const mobile = addBreakpoint(project, MOBILE).id!;
  setDefaultBreakpoint(project, mobile);
  const insert = async () => {
    await page.getByRole("button", { name: "Wireframe block" }).click();
    await menu().click();
    const dialog = page.getByRole("dialog", { name: "New wireframe from template" });
    await dialog.getByRole("button", { name: /Checkout/ }).click();
    const [id] = selection.getSnapshot();
    const screens = sectionScreens(project, BOARD, id!);
    expect(screens.map((s) => s.key)).toEqual(["Cart", "Payment", "Confirmation"]);
    expect(screens.every((s) => s.breakpointId === mobile)).toBe(true);
    return id!;
  };
  const id = await insert();
  const section = project.boards.at(BOARD)!.record("nodes")!.get(id)!;
  const { width, height } = camera.getViewport();
  expect(section.x + section.w / 2).toBeCloseTo(width - 100);
  expect(section.y + section.h / 2).toBeCloseTo(height + 50);
  const ids = readZOrder(project, BOARD);
  expect(await insert()).not.toBe(id);
  expect(readZOrder(project, BOARD).filter((key) => !ids.includes(key))).toHaveLength(ids.length);
});
it("disables insertion for read-only boards", async () => {
  await renderWhiteboard([], { readOnly: true });
  await page.getByRole("button", { name: "Wireframe block" }).click();
  await expect.element(menu()).toHaveAttribute("aria-disabled", "true");
});
