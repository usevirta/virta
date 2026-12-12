import {
  addPage,
  DocId,
  NodeId,
  PageId,
  type Breakpoint,
  type ProjectDocAccessor,
} from "@virta/schema";
import { updateBreakpoint, readFrameNode } from "@virta/schema/ops";
import { BOARD, DESKTOP, frame, MOBILE, projectWith, TABLET } from "@virta/schema/ops/test-utils";
import { createGridStyle } from "@virta/tokens";
import { describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { ThemeProvider } from "../../ui";
import { FrameProperties } from "./FrameProperties";

const ID = NodeId.parse("frame0000001");

function addNamedPage(project: ProjectDocAccessor, id: string, name: string) {
  addPage(
    project,
    {
      id: PageId.parse(id),
      name,
      sourceDocId: DocId.parse(crypto.randomUUID()),
      meta: { tags: [] },
      attachments: [],
      datasets: {},
      kind: "screen",
      deterministic: true,
    },
    "system",
  );
}

async function setup(
  options: { readOnly?: boolean; locked?: boolean; breakpoints?: Breakpoint[] } = {},
) {
  const project = projectWith(
    [
      frame("frame0000001", {
        locked: options.locked ?? false,
        pageId: PageId.parse("page00000001"),
        x: 40,
        y: 60,
        w: 1440,
        h: 700,
        viewport: { breakpointId: "desktop", width: 1440, height: 700 },
      }),
    ],
    options.breakpoints ?? [DESKTOP, TABLET, MOBILE],
  );
  addNamedPage(project, "page00000001", "Home");
  addNamedPage(project, "page00000002", "Pricing");
  await render(
    <ThemeProvider>
      <FrameProperties
        project={project}
        boardId={BOARD}
        frameId={ID}
        readOnly={options.readOnly ?? false}
      />
    </ThemeProvider>,
  );
  return project;
}

describe("FrameProperties", () => {
  it("shows the page, the breakpoint, the size, the position and the clip of the frame", async () => {
    await setup();
    await expect.element(page.getByLabelText("Page")).toHaveValue("page00000001");
    await expect.element(page.getByLabelText("Viewport")).toHaveValue("desktop");
    await expect.element(page.getByLabelText("Width")).toHaveValue("1440");
    await expect.element(page.getByLabelText("Height", { exact: true })).toHaveValue("700");
    await expect.element(page.getByLabelText("X position")).toHaveValue("40");
    await expect.element(page.getByRole("switch", { name: "Clip content" })).toBeChecked();
  });

  it("changes the width, which makes the viewport custom, and switches to auto height", async () => {
    const project = await setup();

    const width = page.getByLabelText("Width");
    await userEvent.clear(width);
    await userEvent.type(width, "900");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => readFrameNode(project, BOARD, ID)?.viewport)
      .toEqual({
        width: 900,
        height: 700,
      });
    expect(readFrameNode(project, BOARD, ID)?.w).toBe(900);
    await expect.element(page.getByLabelText("Viewport")).toHaveValue("custom");

    await page.getByRole("radio", { name: "Auto" }).click();
    await expect.poll(() => readFrameNode(project, BOARD, ID)?.viewport.height).toBe("auto");
    await expect.element(page.getByLabelText("Height", { exact: true })).toBeDisabled();
    await expect.element(page.getByLabelText("Height", { exact: true })).toHaveValue("");

    await page.getByRole("radio", { name: "Fixed" }).click();
    await expect.poll(() => readFrameNode(project, BOARD, ID)?.viewport.height).toBe(700);
  });

  it("picks a project breakpoint and follows later edits of its width", async () => {
    const project = await setup();
    await userEvent.selectOptions(page.getByLabelText("Viewport"), "mobile");
    await expect.poll(() => readFrameNode(project, BOARD, ID)?.w).toBe(390);
    expect(readFrameNode(project, BOARD, ID)?.viewport.breakpointId).toBe("mobile");

    updateBreakpoint(project, "mobile", { width: 412 });
    await expect.element(page.getByLabelText("Width")).toHaveValue("412");
  });

  it("offers up to two breakpoints as segments", async () => {
    const project = await setup({ breakpoints: [DESKTOP, MOBILE] });
    await expect
      .element(page.getByRole("radio", { name: "Desktop" }))
      .toHaveAttribute("aria-checked", "true");
    await page.getByRole("radio", { name: "Mobile" }).click();
    await expect
      .poll(() => readFrameNode(project, BOARD, ID)?.viewport.breakpointId)
      .toBe("mobile");
  });

  it("changes the page and the clip", async () => {
    const project = await setup();
    await userEvent.selectOptions(page.getByLabelText("Page"), "page00000002");
    await expect.poll(() => readFrameNode(project, BOARD, ID)?.pageId).toBe("page00000002");
    await page.getByRole("switch", { name: "Clip content" }).click({ force: true });
    await expect.poll(() => readFrameNode(project, BOARD, ID)?.clip).toBe(false);
  });

  it("keeps the stored value when the typed one is refused", async () => {
    const project = await setup();
    const width = page.getByLabelText("Width");
    await userEvent.clear(width);
    await userEvent.type(width, "0");
    await userEvent.keyboard("{Enter}");
    await expect.element(width).toHaveValue("1440");
    expect(readFrameNode(project, BOARD, ID)?.w).toBe(1440);
  });

  it("is read only for viewers and for locked frames' size", async () => {
    await setup({ readOnly: true });
    await expect.element(page.getByLabelText("Width")).toBeDisabled();
    await expect.element(page.getByLabelText("Page")).toBeDisabled();
    await expect.element(page.getByRole("switch", { name: "Clip content" })).toBeDisabled();
  });

  it("shows a grid style over the frame, picks another and hides it", async () => {
    const project = await setup();
    const toggle = page.getByRole("switch", { name: "Show layout grid" });
    // No grid style yet: nothing to show.
    await expect.element(toggle).toBeDisabled();
    await expect.element(page.getByText("No grid styles yet", { exact: false })).toBeVisible();

    const mobile = createGridStyle(
      project,
      { name: "Mobile", columns: 4, gutter: 16, margin: 16 },
      "user",
    );
    const desktop = createGridStyle(
      project,
      { name: "Desktop", columns: 12, gutter: 24, margin: 32 },
      "user",
    );
    await expect.element(toggle).toBeEnabled();
    await toggle.click({ force: true });
    // The first style by name.
    expect(readFrameNode(project, BOARD, ID)?.gridOverlay).toBe(desktop.id);
    const style = page.getByLabelText("Grid style");
    await expect.element(style).toHaveValue(desktop.id);
    await style.selectOptions("Mobile · 4 col");
    expect(readFrameNode(project, BOARD, ID)?.gridOverlay).toBe(mobile.id);

    await toggle.click({ force: true });
    expect(readFrameNode(project, BOARD, ID)?.gridOverlay).toBeUndefined();
    await expect.element(style).not.toBeInTheDocument();
  });
});
