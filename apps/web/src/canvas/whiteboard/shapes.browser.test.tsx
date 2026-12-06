import { NodeId, type Node, type ProjectDocAccessor } from "@virta/schema";
import { readNodeText, readZOrder } from "@virta/schema/ops";
import { BOARD } from "@virta/schema/ops/test-utils";
import { beforeEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { renderWhiteboard } from "./whiteboard-test-utils";
import type { ToolId, ToolStore } from "../tools/tool-store";

const SHAPE = NodeId.parse("shape0000001");
const TEXT = NodeId.parse("text00000001");

const shape = (patch: Partial<Node> = {}): Node =>
  ({
    id: SHAPE,
    type: "shape",
    shape: "rect",
    x: 200,
    y: 150,
    w: 240,
    h: 160,
    rotation: 0,
    locked: false,
    fill: "#E7E2FF",
    stroke: "#5B3DF5",
    strokeWidth: 3,
    radius: 18,
    text: "",
    ...patch,
  }) as Node;

const textNode = (patch: Partial<Node> = {}): Node =>
  ({
    id: TEXT,
    type: "text",
    x: 200,
    y: 150,
    w: 420,
    h: 45,
    rotation: 0,
    locked: false,
    text: "Open questions",
    fontSize: 32,
    align: "left",
    ...patch,
  }) as Node;

const nodes = (project: ProjectDocAccessor) => project.boards.at(BOARD)?.record("nodes");
const fields = (project: ProjectDocAccessor, id: string) => nodes(project)?.get(id as NodeId);
const textOf = (project: ProjectDocAccessor, id: string) => {
  const node = nodes(project)?.at(id as NodeId)?.y;
  return node ? readNodeText(node) : null;
};
const editor = () => page.getByRole("textbox", { name: "Edit text" });

/** A pointer event on the element at a point of the viewport, relative to its top left corner. */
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

function drawWithTool(from: [number, number], to: [number, number]) {
  const layer = "[data-tool-layer=whiteboard]";
  pointer(layer, "pointerdown", ...from);
  pointer(layer, "pointermove", ...to);
  pointer(layer, "pointerup", ...to);
}

/** Activates a tool and waits for its layer to take the pointer. */
async function pick(tools: ToolStore, tool: ToolId) {
  tools.set(tool);
  await expect
    .poll(() => document.querySelector("[data-tool-layer=whiteboard].ftl--active"))
    .not.toBeNull();
}

async function dblClickBoard(x: number, y: number) {
  await page
    .elementLocator(document.querySelector(".cv") as HTMLElement)
    .dblClick({ position: { x, y } });
}

beforeEach(async () => {
  await page.viewport(1440, 900);
});

describe("shape tools", () => {
  it("draws each shape kind with its tool and selects it", async () => {
    const { project, tools, selection } = await renderWhiteboard();
    const kinds = [
      ["rect", "r"],
      ["ellipse", "o"],
      ["diamond", "d"],
      ["triangle", null],
    ] as const;
    for (const [index, [kind, key]] of kinds.entries()) {
      if (key) await userEvent.keyboard(key);
      await pick(tools, kind);
      const x = 40 + index * 220;
      drawWithTool([x, 100], [x + 200, 250]);
      await expect.poll(() => readZOrder(project, BOARD).length).toBe(index + 1);
      const id = readZOrder(project, BOARD)[index] as string;
      expect(fields(project, id)).toMatchObject({
        type: "shape",
        shape: kind,
        x,
        y: 100,
        w: 200,
        h: 150,
        strokeWidth: 3,
      });
      expect(tools.getSnapshot()).toBe("select");
      expect(selection.getSnapshot()).toEqual([id]);
      const drawn = document.querySelector(`[data-node-id="${id}"] .wb-shape__outline`);
      expect(drawn?.tagName.toLowerCase()).toBe(
        kind === "rect" ? "rect" : kind === "ellipse" ? "ellipse" : "path",
      );
    }
  });

  it("makes a default size shape on a click", async () => {
    const { project, tools } = await renderWhiteboard();
    await pick(tools, "ellipse");
    drawWithTool([500, 400], [500, 400]);
    await expect.poll(() => readZOrder(project, BOARD).length).toBe(1);
    const id = readZOrder(project, BOARD)[0] as string;
    expect(fields(project, id)).toMatchObject({ x: 380, y: 320, w: 240, h: 160 });
  });
});

describe("shape properties", () => {
  it("edits the inner text in place", async () => {
    const { project } = await renderWhiteboard([shape()]);
    await dblClickBoard(320, 230);
    await expect.element(editor()).toHaveFocus();
    await userEvent.keyboard("Upsell module?");
    await userEvent.keyboard("{Enter}");
    await expect.element(editor()).not.toBeInTheDocument();
    expect(textOf(project, SHAPE)).toBe("Upsell module?");
    await expect.element(page.getByText("Upsell module?", { exact: true })).toBeVisible();
  });

  it("changes fill, stroke, stroke width, radius and kind from the inspector", async () => {
    const { project, selection } = await renderWhiteboard([shape({ text: "A/B test" })]);
    selection.set([SHAPE]);
    await page
      .getByRole("radiogroup", { name: "Fill" })
      .getByRole("radio", { name: "Sand" })
      .click();
    await page
      .getByRole("radiogroup", { name: "Stroke", exact: true })
      .getByRole("radio", { name: "Amber" })
      .click();
    await expect
      .poll(() => fields(project, SHAPE))
      .toMatchObject({
        fill: "#FFF1D6",
        stroke: "#B54708",
      });
    const outline = document.querySelector<SVGElement>(".wb-shape__outline");
    expect(outline?.style.fill).toBe("rgb(255, 241, 214)");

    const width = page.getByRole("textbox", { name: "Stroke width" });
    await width.fill("6");
    await userEvent.keyboard("{Enter}");
    const radius = page.getByRole("textbox", { name: "Corner radius" });
    await radius.fill("4");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => fields(project, SHAPE)).toMatchObject({ strokeWidth: 6, radius: 4 });

    await page.getByRole("radio", { name: "Triangle" }).click();
    await expect.poll(() => fields(project, SHAPE)).toMatchObject({ shape: "triangle" });
    await expect
      .element(page.getByRole("textbox", { name: "Corner radius" }))
      .not.toBeInTheDocument();
    const path = document.querySelector(`[data-node-id="${SHAPE}"] path`);
    expect(path?.getAttribute("d")).toBe("M120 3 L237 157 L3 157 Z");

    const inner = page.getByRole("textbox", { name: "Text in the shape" });
    await expect.element(inner).toHaveValue("A/B test");
    await inner.click();
    await userEvent.keyboard("{End}!");
    await expect.poll(() => textOf(project, SHAPE)).toBe("A/B test!");
  });
});

describe("text nodes", () => {
  it("creates text with the tool, types it, and removes one left empty", async () => {
    const { project, tools } = await renderWhiteboard();
    await userEvent.keyboard("t");
    expect(tools.getSnapshot()).toBe("text");
    await pick(tools, "text");
    drawWithTool([300, 200], [300, 200]);
    await expect.element(editor()).toHaveFocus();
    const id = readZOrder(project, BOARD)[0] as string;
    expect(fields(project, id)).toMatchObject({ type: "text", fontSize: 24, align: "left" });
    await userEvent.keyboard("Open questions");
    await userEvent.keyboard("{Enter}");
    await expect.element(editor()).not.toBeInTheDocument();
    expect(textOf(project, id)).toBe("Open questions");

    await pick(tools, "text");
    drawWithTool([300, 500], [300, 500]);
    await expect.element(editor()).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => readZOrder(project, BOARD)).toEqual([id]);
  });

  it("keeps a text node left empty here when a collaborator typed in it meanwhile", async () => {
    const { project } = await renderWhiteboard([textNode({ text: "" })]);
    await dblClickBoard(260, 170);
    await expect.element(editor()).toHaveFocus();
    const field = document.querySelector<HTMLTextAreaElement>(".wb-edit__field");
    // An input method holds the field, so the remote text has not reached it yet.
    field?.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    const shared = nodes(project)?.at(TEXT)?.y.get("text") as {
      insert: (i: number, s: string) => void;
    };
    project.doc.transact(() => {
      shared.insert(0, "From Maya");
    }, "remote");
    expect(field?.value).toBe("");
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    await expect.element(editor()).not.toBeInTheDocument();
    expect(textOf(project, TEXT)).toBe("From Maya");
  });

  it("sets size and alignment from the inspector", async () => {
    const { project, selection } = await renderWhiteboard([textNode()]);
    selection.set([TEXT]);
    const size = page.getByRole("textbox", { name: "Font size" });
    await size.fill("64");
    await userEvent.keyboard("{Enter}");
    await page.getByRole("radio", { name: "Align center" }).click();
    await expect.poll(() => fields(project, TEXT)).toMatchObject({ fontSize: 64, align: "center" });
    const drawn = document.querySelector<HTMLElement>(`[data-node-id="${TEXT}"] .wb-text`);
    expect(drawn?.style.fontSize).toBe("64px");
    expect(drawn?.style.textAlign).toBe("center");
  });

  it("leaves Enter and Esc to an input method while it composes", async () => {
    await renderWhiteboard([textNode()]);
    await dblClickBoard(260, 170);
    await expect.element(editor()).toHaveFocus();
    const field = document.querySelector<HTMLTextAreaElement>(".wb-edit__field");
    const press = (key: string, init: KeyboardEventInit, keyCode?: number) => {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
      if (keyCode !== undefined) Object.defineProperty(event, "keyCode", { value: keyCode });
      field?.dispatchEvent(event);
    };
    press("Enter", { isComposing: true });
    press("Escape", { isComposing: true });
    // Some browsers only flag the key events of a composition with the key code 229.
    press("Enter", {}, 229);
    press("Escape", {}, 229);
    await expect.element(editor()).toBeInTheDocument();
    press("Enter", {});
    await expect.element(editor()).not.toBeInTheDocument();
  });

  it("grows a text node to fit its text when the edit ends", async () => {
    const { project } = await renderWhiteboard([textNode({ w: 200 })]);
    await dblClickBoard(260, 170);
    await expect.element(editor()).toHaveFocus();
    await userEvent.keyboard("{End} and a few more words that wrap");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => Number(fields(project, TEXT)?.h)).toBeGreaterThan(45);
  });
});
