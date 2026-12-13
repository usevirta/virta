import { NodeId, type Node, type ProjectDocAccessor } from "@virta/schema";
import { readNodeText, readZOrder } from "@virta/schema/ops";
import { BOARD, frame } from "@virta/schema/ops/test-utils";
import { beforeEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import * as Y from "yjs";
import { presenceOn } from "../../test/fake-presence";
import { MAYA, ME, renderWhiteboard } from "./whiteboard-test-utils";

const STICKY = NodeId.parse("sticky000001");

const sticky = (patch: Partial<Node> = {}): Node =>
  ({
    id: STICKY,
    type: "sticky",
    x: 200,
    y: 150,
    w: 300,
    h: 260,
    rotation: 0,
    locked: false,
    text: "Ship it",
    color: "yellow",
    author: ME.id,
    ...patch,
  }) as Node;

const nodeMap = (project: ProjectDocAccessor, id: string) =>
  project.boards.at(BOARD)?.record("nodes")?.at(NodeId.parse(id))?.y;
const textOf = (project: ProjectDocAccessor, id: string) => {
  const node = nodeMap(project, id);
  return node ? readNodeText(node) : null;
};
const editor = () => page.getByRole("textbox", { name: "Edit text" });

/** Clicks the board at a point of the viewport, relative to its top left corner. */
async function clickBoard(x: number, y: number, options: { dbl?: boolean } = {}) {
  const target = page.elementLocator(document.querySelector(".cv") as HTMLElement);
  if (options.dbl) await target.dblClick({ position: { x, y } });
  else await target.click({ position: { x, y } });
}

/** A pointer event on the selection surface at a point of the viewport. */
function pointer(type: string, x: number, y: number) {
  const surface = document.querySelector(".sel") as HTMLElement;
  const rect = surface.getBoundingClientRect();
  surface.dispatchEvent(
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

beforeEach(async () => {
  await page.viewport(1440, 900);
});

describe("sticky tool", () => {
  it("creates a sticky where the board is clicked, authored by the user, and opens its editor", async () => {
    const { project, tools, selection } = await renderWhiteboard();
    await page.getByRole("button", { name: "Sticky note", exact: true }).click();
    expect(tools.getSnapshot()).toBe("sticky");
    await clickBoard(400, 300);
    await expect.poll(() => readZOrder(project, BOARD).length).toBe(1);
    const [id] = readZOrder(project, BOARD);
    const node = project.boards
      .at(BOARD)
      ?.record("nodes")
      ?.get(id as NodeId);
    expect(node).toMatchObject({ type: "sticky", color: "yellow", author: ME.id, w: 300, h: 260 });
    expect(nodeMap(project, id as string)?.get("text")).toBeInstanceOf(Y.Text);
    expect(tools.getSnapshot()).toBe("select");
    expect(selection.getSnapshot()).toEqual([id]);
    await expect.element(editor()).toHaveFocus();

    await userEvent.keyboard("Card errors feel harsh");
    await expect.poll(() => textOf(project, id as string)).toBe("Card errors feel harsh");
    await userEvent.keyboard("{Escape}");
    await expect.element(editor()).not.toBeInTheDocument();
    const drawn = document.querySelector(`[data-node-id="${id}"]`);
    expect(drawn?.tagName.toLowerCase()).toBe("g");
    expect(drawn?.textContent).toContain("Card errors feel harsh");
    expect(drawn?.textContent).toContain("Gabriele");
  });

  it("is a tool key (N)", async () => {
    const { tools } = await renderWhiteboard();
    await userEvent.keyboard("n");
    expect(tools.getSnapshot()).toBe("sticky");
  });
});

describe("sticky editing", () => {
  it("edits the text in place on double click and follows remote typing", async () => {
    const { project, publisher } = await renderWhiteboard([sticky()]);
    await clickBoard(350, 280, { dbl: true });
    await expect.element(editor()).toHaveValue("Ship it");
    expect(publisher.getState().editing).toEqual({ kind: "node", id: STICKY });
    // The text drawn on the board gives way to the editor.
    expect(document.querySelector(`[data-node-id="${STICKY}"]`)?.textContent).not.toContain(
      "Ship it",
    );
    await userEvent.keyboard("{End}!");
    await expect.poll(() => textOf(project, STICKY)).toBe("Ship it!");

    // A collaborator types at the start: the field follows and the caret stays after "!".
    const text = nodeMap(project, STICKY)?.get("text") as Y.Text;
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(project.doc));
    const remoteText = remote.getMap("boards").get(BOARD) as Y.Map<unknown> | undefined;
    const remoteNode = (remoteText?.get("nodes") as Y.Map<Y.Map<unknown>>).get(STICKY);
    (remoteNode?.get("text") as Y.Text).insert(0, "Now: ");
    Y.applyUpdate(project.doc, Y.encodeStateAsUpdate(remote, Y.encodeStateVector(project.doc)));
    expect(text.toJSON()).toBe("Now: Ship it!");
    await expect.element(editor()).toHaveValue("Now: Ship it!");
    await userEvent.keyboard("?");
    await expect.poll(() => textOf(project, STICKY)).toBe("Now: Ship it!?");

    await page.getByRole("button", { name: "Move", exact: true }).click();
    await expect.element(editor()).not.toBeInTheDocument();
    expect(publisher.getState().editing).toBeNull();
  });

  it("does not open the editor while a peer edits the sticky and names them", async () => {
    const { peer, publisher } = await renderWhiteboard([sticky()]);
    peer.set(presenceOn(MAYA, BOARD, { editing: { kind: "node", id: STICKY } }));
    await expect.element(page.getByText("Maya is editing", { exact: true })).toBeVisible();
    await clickBoard(350, 280, { dbl: true });
    await expect.element(page.getByText("Maya is editing this text")).toBeVisible();
    expect(document.querySelector(".wb-edit")).toBeNull();
    expect(publisher.getState().editing).toBeNull();
  });

  it("changes the color from the inspector and keeps the author", async () => {
    const { project, selection } = await renderWhiteboard([sticky()]);
    selection.set([STICKY]);
    const colors = page.getByRole("radiogroup", { name: "Color" });
    await expect.element(colors.getByRole("radio", { name: "Yellow" })).toBeChecked();
    await colors.getByRole("radio", { name: "Blue" }).click();
    await expect.poll(() => nodeMap(project, STICKY)?.get("color")).toBe("blue");
    await expect.element(colors.getByRole("radio", { name: "Blue" })).toBeChecked();
    const paper = document.querySelector<SVGRectElement>(".wb-sticky__paper");
    expect(paper?.style.fill).toBe("var(--sticky-blue)");
    const meta = document.querySelector(".wb-author");
    expect(meta?.getAttribute("aria-label")).toBe("Added by Gabriele Rossi");
    expect(meta?.textContent).toContain("Gabriele Rossi");
    expect(nodeMap(project, STICKY)?.get("author")).toBe(ME.id);
  });

  it("edits the text from the inspector", async () => {
    const { project, selection } = await renderWhiteboard([sticky()]);
    selection.set([STICKY]);
    const field = page.getByRole("textbox", { name: "Text", exact: true });
    await expect.element(field).toHaveValue("Ship it");
    await field.click();
    await userEvent.keyboard("{End} now");
    await expect.poll(() => textOf(project, STICKY)).toBe("Ship it now");
  });

  it("follows a move gesture before it is committed, in one write", async () => {
    const { project } = await renderWhiteboard([sticky()]);
    const group = () => document.querySelector(`[data-node-id="${STICKY}"]`);
    pointer("pointerdown", 300, 250);
    pointer("pointermove", 350, 280);
    pointer("pointermove", 400, 300);
    await expect.poll(() => group()?.getAttribute("transform")).toBe("translate(300 200)");
    expect(nodeMap(project, STICKY)?.get("x")).toBe(200);
    pointer("pointerup", 400, 300);
    await expect.poll(() => nodeMap(project, STICKY)?.get("x")).toBe(300);
    expect(group()?.getAttribute("transform")).toBe("translate(300 200)");
  });

  it("does not open the editor for viewers", async () => {
    await renderWhiteboard([sticky()], { readOnly: true });
    await clickBoard(350, 280, { dbl: true });
    expect(document.querySelector(".wb-edit")).toBeNull();
  });
});

describe("svg layers", () => {
  it("draws whiteboard nodes in SVG layers between the frames, in z-order", async () => {
    await renderWhiteboard([
      sticky({ id: NodeId.parse("sticky00000a") }),
      frame("frame0000001", { x: 600, y: 100 }),
      sticky({ id: NodeId.parse("sticky00000b"), x: 700 }),
      frame("frame0000002", { x: 900, y: 100 }),
    ]);
    const layer = document.querySelector(".nd-layer");
    const order = [...(layer?.children ?? [])].map((child) =>
      child.tagName.toLowerCase() === "svg"
        ? [...child.querySelectorAll("[data-node-id]")].map((g) => g.getAttribute("data-node-id"))
        : child.getAttribute("data-node-id"),
    );
    expect(order).toEqual([["sticky00000a"], "frame0000001", ["sticky00000b"], "frame0000002"]);
  });
});

it("moves and resizes a sticky through the Position fields", async () => {
  const { project, selection } = await renderWhiteboard([sticky()]);
  selection.set([STICKY]);
  const position = page.getByRole("region", { name: "Position" });
  for (const [name, key, value] of [
    ["X position", "x", -25],
    ["Y position", "y", 77],
    ["Width", "w", 350],
    ["Height", "h", 240],
  ] as const) {
    const field = position.getByRole("textbox", { name });
    await field.fill(String(value));
    await userEvent.keyboard("{Enter}");
    expect(nodeMap(project, STICKY)?.get(key)).toBe(value);
  }
});
it("disables sticky geometry for viewers", async () => {
  const { selection } = await renderWhiteboard([sticky()], { readOnly: true });
  selection.set([STICKY]);
  await expect.element(page.getByRole("textbox", { name: "X position" })).toBeDisabled();
});
