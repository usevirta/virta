import { NodeId, PageId, type FrameNode } from "@virta/schema";
import { readBreakpointSettings } from "@virta/schema/ops";
import { BOARD, DESKTOP, frame, MOBILE, projectWith, TABLET } from "@virta/schema/ops/test-utils";
import { describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { ThemeProvider, ToastProvider } from "../ui";
import { BreakpointsSettings } from "./BreakpointsSettings";

const bound: FrameNode = frame("frame0000001", {
  pageId: PageId.parse("page00000001"),
  w: 768,
  viewport: { breakpointId: "tablet", width: 768, height: "auto" },
});

async function setup(readOnly = false) {
  const project = projectWith([bound], [DESKTOP, TABLET, MOBILE]);
  await render(
    <ThemeProvider>
      <ToastProvider>
        <BreakpointsSettings project={project} readOnly={readOnly} />
      </ToastProvider>
    </ThemeProvider>,
  );
  return project;
}

const rows = () => page.getByRole("group");
const row = (name: string) => page.getByRole("group", { name, exact: true });
const list = (project: ReturnType<typeof projectWith>) =>
  readBreakpointSettings(project).breakpoints;

async function type(label: string, scope: ReturnType<typeof row>, value: string) {
  const field = scope.getByLabelText(label, { exact: true });
  await userEvent.clear(field);
  if (value !== "") await userEvent.type(field, value);
  await userEvent.keyboard("{Enter}");
}

describe("BreakpointsSettings", () => {
  it("lists the breakpoints with their width and the default marked", async () => {
    await setup();
    await expect.element(rows().nth(0)).toBeVisible();
    await expect.element(row("Desktop").getByLabelText("Width")).toHaveValue("1440");
    await expect
      .element(row("Desktop").getByRole("button", { name: "Default breakpoint" }))
      .toHaveAttribute("aria-pressed", "true");
    await expect
      .element(row("Tablet").getByRole("button", { name: "Make default" }))
      .toHaveAttribute("aria-pressed", "false");
  });

  it("changes a width, and the frames bound to it follow", async () => {
    const project = await setup();
    await type("Width", row("Tablet"), "820");
    await expect.poll(() => list(project)[1]?.width).toBe(820);
    expect(
      project.boards.at(BOARD)?.record("nodes")?.get(NodeId.parse("frame0000001")),
    ).toMatchObject({
      w: 820,
      viewport: { breakpointId: "tablet", width: 820 },
    });
  });

  it("sets and clears the optional height", async () => {
    const project = await setup();
    await type("Height", row("Mobile"), "844");
    await expect.poll(() => list(project)[2]?.height).toBe(844);
    await type("Height", row("Mobile"), "");
    await expect.poll(() => list(project)[2]?.height).toBeUndefined();
  });

  it("renames a breakpoint and refuses a name another one uses", async () => {
    const project = await setup();
    await type("Name", row("Mobile"), "Phone");
    await expect.poll(() => list(project)[2]?.name).toBe("Phone");

    await type("Name", row("Tablet"), "desktop");
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Another breakpoint already uses this name.");
    expect(list(project)[1]?.name).toBe("Tablet");
  });

  it("refuses a width out of range with a message", async () => {
    const project = await setup();
    await type("Width", row("Tablet"), "100");
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("Width must be a whole number between 200 and 3840 px.");
    expect(list(project)[1]?.width).toBe(768);
  });

  it("makes another breakpoint the default", async () => {
    const project = await setup();
    await row("Mobile").getByRole("button", { name: "Make default" }).click();
    await expect.poll(() => readBreakpointSettings(project).defaultBreakpointId).toBe("mobile");
    await expect
      .element(row("Desktop").getByRole("button", { name: "Remove breakpoint" }))
      .toBeEnabled();
    await expect
      .element(row("Mobile").getByRole("button", { name: "Remove breakpoint" }))
      .toBeDisabled();
  });

  it("adds a breakpoint with focus on its name, and removes one", async () => {
    const project = await setup();
    await page.getByRole("button", { name: "Add breakpoint" }).click();
    await expect.poll(() => list(project)).toHaveLength(4);
    expect(list(project)[3]).toMatchObject({ name: "Breakpoint 4", width: 1024 });
    await expect.poll(() => document.activeElement?.getAttribute("aria-label")).toBe("Name");

    await row("Tablet").getByRole("button", { name: "Remove breakpoint" }).click();
    await expect.poll(() => list(project).map((b) => b.id)).not.toContain("tablet");
    expect(
      project.boards.at(BOARD)?.record("nodes")?.get(NodeId.parse("frame0000001")),
    ).toMatchObject({ viewport: { width: 768, height: "auto" } });
  });

  it("is read only for viewers", async () => {
    await setup(true);
    await expect.element(row("Tablet").getByLabelText("Width")).toBeDisabled();
    await expect.element(page.getByRole("button", { name: "Add breakpoint" })).toBeDisabled();
  });
});
