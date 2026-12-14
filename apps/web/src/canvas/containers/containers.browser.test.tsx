import { NodeId, type Node, type ProjectDocAccessor } from "@virta/schema";
import { groupNodes, readZOrder } from "@virta/schema/ops";
import { BOARD, frame } from "@virta/schema/ops/test-utils";
import { beforeEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { renderWhiteboard } from "../whiteboard/whiteboard-test-utils";
import type { ToolStore } from "../tools/tool-store";

const AREA = NodeId.parse("section00001");
const A = NodeId.parse("sticky000001");
const B = NodeId.parse("sticky000002");

const sticky = (id: NodeId, x: number, y: number, patch: Partial<Node> = {}): Node =>
  ({
    id,
    type: "sticky",
    x,
    y,
    w: 100,
    h: 100,
    rotation: 0,
    locked: false,
    text: "",
    color: "yellow",
    ...patch,
  }) as Node;

const section = (patch: Partial<Node> = {}): Node =>
  ({
    id: AREA,
    type: "section",
    x: 100,
    y: 100,
    w: 400,
    h: 300,
    rotation: 0,
    locked: false,
    name: "Ideas",
    fill: "yellow",
    role: "default",
    ...patch,
  }) as Node;

const nodes = (project: ProjectDocAccessor) => project.boards.at(BOARD)?.record("nodes");
const fields = (project: ProjectDocAccessor, id: string) =>
  nodes(project)?.get(id as NodeId) as Record<string, unknown> | undefined;

/** A pointer event on the element at a point of the canvas, relative to its top left corner. */
function pointer(selector: string, type: string, x: number, y: number) {
  const target = document.querySelector(selector) as HTMLElement;
  const rect = (document.querySelector(".cv") as HTMLElement).getBoundingClientRect();
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      button: 0,
      clientX: rect.left + x,
      clientY: rect.top + y,
    }),
  );
}

function click(x: number, y: number) {
  pointer(".sel", "pointerdown", x, y);
  pointer(".sel", "pointerup", x, y);
}

function doubleClick(x: number, y: number) {
  click(x, y);
  click(x, y);
  const rect = (document.querySelector(".cv") as HTMLElement).getBoundingClientRect();
  document.querySelector(".sel")?.dispatchEvent(
    new MouseEvent("dblclick", {
      bubbles: true,
      cancelable: true,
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

async function pickSection(tools: ToolStore) {
  tools.set("section");
  await expect
    .poll(() => document.querySelector("[data-tool-layer=whiteboard].ftl--active"))
    .not.toBeNull();
}

beforeEach(async () => {
  await page.viewport(1440, 900);
});

describe("sections", () => {
  it("are drawn with the section tool, named and filled, and take in what they cover", async () => {
    const { project, tools, selection } = await renderWhiteboard([sticky(A, 150, 150)]);
    await pickSection(tools);
    drag("[data-tool-layer=whiteboard]", [100, 100], [600, 500]);
    await expect.poll(() => readZOrder(project, BOARD).length).toBe(2);
    const [id] = readZOrder(project, BOARD);
    expect(fields(project, id ?? "")).toMatchObject({
      type: "section",
      name: "Section 1",
      fill: "green",
      x: 100,
      y: 100,
      w: 500,
      h: 400,
    });
    expect(fields(project, A)?.parentId).toBe(id);
    expect(selection.getSnapshot()).toEqual([id]);
    expect(tools.getSnapshot()).toBe("select");
    await expect.element(page.getByText("Section 1", { exact: true })).toBeVisible();
  });

  it("adopt a node dropped inside, move it along and let it go when dropped outside", async () => {
    const { project } = await renderWhiteboard([section(), sticky(A, 700, 150)]);
    drag(".sel", [750, 200], [300, 250]);
    await expect.poll(() => fields(project, A)?.parentId).toBe(AREA);
    // Dragging the section's empty area moves the section and its child.
    drag(".sel", [450, 350], [550, 450]);
    await expect.poll(() => fields(project, AREA)).toMatchObject({ x: 200, y: 200 });
    expect(fields(project, A)).toMatchObject({ x: 350, y: 300 });
    drag(".sel", [400, 350], [1000, 700]);
    await expect.poll(() => fields(project, A)?.parentId).toBeUndefined();
  });

  it("place a new sticky inside as a child", async () => {
    const { project, tools } = await renderWhiteboard([section()]);
    tools.set("sticky");
    await expect
      .poll(() => document.querySelector("[data-tool-layer=whiteboard].ftl--active"))
      .not.toBeNull();
    pointer("[data-tool-layer=whiteboard]", "pointerdown", 300, 250);
    pointer("[data-tool-layer=whiteboard]", "pointerup", 300, 250);
    await expect.poll(() => readZOrder(project, BOARD).length).toBe(2);
    const id = readZOrder(project, BOARD)[1] ?? "";
    expect(fields(project, id)).toMatchObject({ type: "sticky", parentId: AREA });
  });

  it("resize without scaling their children", async () => {
    const { project, selection } = await renderWhiteboard([
      section(),
      sticky(A, 150, 150, { parentId: AREA }),
    ]);
    selection.set([AREA]);
    await expect.poll(() => document.querySelector("[data-handle=se]")).not.toBeNull();
    drag("[data-handle=se]", [500, 400], [700, 500]);
    await expect.poll(() => fields(project, AREA)).toMatchObject({ w: 600, h: 400 });
    expect(fields(project, A)).toMatchObject({ x: 150, y: 150, w: 100, h: 100 });
  });

  it("have no rotate handle", async () => {
    const { selection } = await renderWhiteboard([section()]);
    selection.set([AREA]);
    await expect.poll(() => document.querySelector("[data-handle=se]")).not.toBeNull();
    expect(document.querySelector("[data-handle=rotate]")).toBeNull();
  });

  it.each([
    ["below its frames", false],
    ["stacked above its frames", true],
  ])("never hide their frames: a section %s lets a click pick the frame", async (_, above) => {
    const inner = frame("frame0000001", { name: "Home", x: 150, y: 200, parentId: AREA });
    const { selection } = await renderWhiteboard(
      above ? [inner, section({ w: 600, h: 500 })] : [section({ w: 600, h: 500 }), inner],
    );
    await expect
      .poll(() => document.querySelector(`[data-node-id=${inner.id}] .nd-flabel__main`))
      .not.toBeNull();
    // The frame's body.
    click(300, 300);
    expect(selection.getSnapshot()).toEqual([inner.id]);
    // The section's empty area.
    click(650, 550);
    expect(selection.getSnapshot()).toEqual([AREA]);
    // The frame's title, above its body inside the section.
    const label = document.querySelector(`[data-node-id=${inner.id}] .nd-flabel__main`);
    const box = (label as HTMLElement).getBoundingClientRect();
    const cv = (document.querySelector(".cv") as HTMLElement).getBoundingClientRect();
    click(box.left - cv.left + 4, box.top - cv.top + box.height / 2);
    expect(selection.getSnapshot()).toEqual([inner.id]);
  });

  it("rename from the title and from the inspector, and change color", async () => {
    const { project, selection } = await renderWhiteboard([section()]);
    await expect.element(page.getByText("Ideas", { exact: true })).toBeVisible();
    const chip = document.querySelector(".nd-section__chip") as HTMLElement;
    const box = chip.getBoundingClientRect();
    const cv = (document.querySelector(".cv") as HTMLElement).getBoundingClientRect();
    doubleClick(box.left - cv.left + box.width / 2, box.top - cv.top + box.height / 2);
    expect(selection.getSnapshot()).toEqual([AREA]);
    const field = page.getByRole("textbox", { name: "Name" }).first();
    await expect.element(field).toHaveFocus();
    await userEvent.keyboard("{Control>}a{/Control}{Meta>}a{/Meta}Roadmap{Enter}");
    await expect.poll(() => fields(project, AREA)?.name).toBe("Roadmap");
    await expect.element(page.getByText("Roadmap", { exact: true })).toBeVisible();
    await page.getByRole("radio", { name: "Violet" }).click();
    await expect.poll(() => fields(project, AREA)?.fill).toBe("violet");
  });
});

describe("groups", () => {
  it("are picked whole; a double click selects the member inside", async () => {
    const { project, selection } = await renderWhiteboard([
      sticky(A, 100, 100),
      sticky(B, 300, 100),
    ]);
    const group = groupNodes(project, BOARD, [A, B]) ?? "";
    await expect
      .poll(() => {
        click(150, 150);
        return selection.getSnapshot();
      })
      .toEqual([group]);
    doubleClick(350, 150);
    expect(selection.getSnapshot()).toEqual([B]);
    // Inside the group, a click picks a sibling and a drag moves it alone.
    click(150, 150);
    expect(selection.getSnapshot()).toEqual([A]);
    drag(".sel", [150, 150], [150, 350]);
    await expect.poll(() => fields(project, A)).toMatchObject({ x: 100, y: 300 });
    expect(fields(project, B)).toMatchObject({ x: 300, y: 100 });
    expect(fields(project, A)?.parentId).toBe(group);
    // Outside, a click on a member picks the group again.
    click(1000, 700);
    click(350, 150);
    expect(selection.getSnapshot()).toEqual([group]);
  });

  it("are hit only on their members: a click between them reaches the node below", async () => {
    const below = NodeId.parse("sticky000003");
    const { project, selection } = await renderWhiteboard([
      sticky(below, 250, 100),
      sticky(A, 100, 100),
      sticky(B, 400, 100),
    ]);
    const group = groupNodes(project, BOARD, [A, B]) ?? "";
    await expect
      .poll(() => {
        click(150, 150);
        return selection.getSnapshot();
      })
      .toEqual([group]);
    // Between the members, inside the group's bounds: the sticky below is picked.
    click(300, 150);
    expect(selection.getSnapshot()).toEqual([below]);
    // An empty spot inside the bounds picks nothing.
    click(375, 150);
    expect(selection.getSnapshot()).toEqual([]);
  });

  it("show their item count and actions in the inspector", async () => {
    const { project, selection } = await renderWhiteboard([
      sticky(A, 100, 100),
      sticky(B, 400, 100),
    ]);
    const group = groupNodes(project, BOARD, [A, B]);
    if (group === null) throw new Error("not grouped");
    selection.set([group]);
    // A group has no rotation of its own: no rotate handle.
    await expect.poll(() => document.querySelector("[data-handle=se]")).not.toBeNull();
    expect(document.querySelector("[data-handle=rotate]")).toBeNull();
    const panel = page.getByRole("region", { name: "Group" });
    await expect.element(panel.getByText("2 items inside")).toBeVisible();
    await panel.getByRole("button", { name: "Duplicate" }).click();
    await expect.poll(() => readZOrder(project, BOARD).length).toBe(6);
    const copy = selection.getSnapshot()[0] ?? "";
    expect(fields(project, copy)).toMatchObject({ type: "group" });
    await page
      .getByRole("region", { name: "Group" })
      .getByRole("button", { name: "Ungroup" })
      .click();
    await expect.poll(() => fields(project, copy)).toBeUndefined();
    expect(selection.getSnapshot()).toHaveLength(2);
    selection.set([group]);
    await page
      .getByRole("region", { name: "Group" })
      .getByRole("button", { name: "Delete" })
      .click();
    await expect.poll(() => readZOrder(project, BOARD)).toHaveLength(2);
    expect(fields(project, A)).toBeUndefined();
    expect(selection.getSnapshot()).toEqual([]);
  });
});
