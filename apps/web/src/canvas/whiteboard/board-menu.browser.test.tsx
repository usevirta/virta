import { AssetId, newId } from "@virta/schema";
import { createNode, createSection, createSticky } from "@virta/schema/ops";
import { BOARD } from "@virta/schema/ops/test-utils";
import { beforeEach, expect, it } from "vitest";
import { page } from "vitest/browser";
import { ME, renderWhiteboard } from "./whiteboard-test-utils";

beforeEach(async () => {
  await page.viewport(1440, 900);
});

function open(x = 200, y = 180) {
  const surface = document.querySelector(".sel")!;
  const { left, top } = surface.getBoundingClientRect();
  surface.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: left + x,
      clientY: top + y,
    }),
  );
}
const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
const box = { x: 100, y: 100, w: 300, h: 260 };

it("places an authored sticky in board coordinates and tilts only the idle paper", async () => {
  const { project, selection, edits } = await renderWhiteboard([], {
    camera: { x: 40, y: 20, zoom: 2 },
  });
  open(440, 380);
  await item("Add sticky here").click();
  await expect.element(page.getByRole("textbox", { name: "Edit text" })).toBeVisible();
  const id = selection.getSnapshot()[0]!;
  const note = project.boards.at(BOARD)?.record("nodes")?.at(id)?.y;
  expect(note?.toJSON()).toMatchObject({
    author: ME.id,
    x: 50,
    y: 50,
    rotation: 0,
    color: "yellow",
  });
  expect(document.querySelector(".wb-tilt")).toBeNull();
  edits.close();
  await expect.poll(() => document.querySelector(".wb-tilt")).toBeTruthy();
  expect(note?.get("rotation")).toBe(0);
});

it("offers the Focus shortcuts and the full whiteboard submenu behind More", async () => {
  await renderWhiteboard([], { mode: "focus" });
  open();
  for (const name of ["Sticky", "Frame", "Fit", "Links", "Tokens", "More"])
    await expect.element(item(name)).toBeVisible();
  await item("More").click();
  for (const name of ["Show resolved comments", "Show prototype links"])
    await expect.element(page.getByRole("menuitemcheckbox", { name })).toBeVisible();
  await item("Whiteboard").click();
  for (const name of ["Dot voting", "Timer", "Spotlight me", "All comments"])
    await expect.element(item(name)).toBeVisible();
});

it("activates the frame tool", async () => {
  const { tools } = await renderWhiteboard();
  open();
  await item("New frame (page)").click();
  expect(tools.getSnapshot()).toBe("frame");
});

it("changes sticky color and opens the comment tool", async () => {
  const { project, tools } = await renderWhiteboard();
  const note = createSticky(project, BOARD, box);
  await expect.poll(() => document.querySelector(".wb-sticky")).toBeTruthy();
  open();
  await expect.element(item("Start dot voting")).toBeVisible();
  await item("Color").click();
  await expect
    .element(page.getByRole("menuitemcheckbox", { name: "Yellow" }))
    .toHaveAttribute("aria-checked", "true");
  await page.getByRole("menuitemcheckbox", { name: "Pink" }).click();
  await expect
    .poll(() => document.querySelector(".wb-sticky")?.getAttribute("data-color"))
    .toBe("pink");
  expect(project.boards.at(BOARD)?.record("nodes")?.at(note.id)?.y.get("color")).toBe("pink");
  open();
  await item("Comment here").click();
  expect(tools.getSnapshot()).toBe("comment");
});

it("selects just the section's direct children", async () => {
  const { project, selection } = await renderWhiteboard();
  const note = createSticky(project, BOARD, box);
  createSection(project, BOARD, { x: 40, y: 40, w: 600, h: 500, name: "Notes" });
  await expect.poll(() => document.querySelector(".nd-section__chip")).toBeTruthy();
  open(70, 80);
  await expect.element(item("Rename")).toBeVisible();
  await expect.element(item("Mark as wireframe")).toBeVisible();
  await item("Select contents").click();
  expect(selection.getSnapshot()).toEqual([note.id]);
});

it("offers assets on images and disables edits for guests", async () => {
  const { project } = await renderWhiteboard([], { readOnly: true });
  createNode(project, BOARD, {
    ...box,
    id: newId<"NodeId">(),
    type: "image",
    assetId: AssetId.parse(crypto.randomUUID()),
    locked: false,
    rotation: 0,
  });
  await expect.poll(() => document.querySelector(".wb-image")).toBeTruthy();
  open();
  await expect.element(item("Show in assets")).toBeVisible();
  for (const name of [/^Comment here/, /^Duplicate/, /^Delete/])
    await expect
      .element(page.getByRole("menuitem", { name }))
      .toHaveAttribute("aria-disabled", "true");
});
