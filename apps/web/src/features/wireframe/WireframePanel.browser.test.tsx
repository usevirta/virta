import { addNode, addPage, DocId } from "@virta/schema";
import {
  createShape,
  adoptIntoSections,
  addBreakpoint,
  createSection,
  readWireframe,
} from "@virta/schema/ops";
import { BOARD, frame, MOBILE } from "@virta/schema/ops/test-utils";
import { createCollection } from "@virta/tokens";
import { beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { linkedLibrariesStore } from "../../canvas/frame/linked-libraries";
import { renderWhiteboard, TEST_PROJECT_ID } from "../../canvas/whiteboard/whiteboard-test-utils";
import type * as Y from "yjs";

// The editor is laid out for phones below 700 px wide.
beforeEach(async () => {
  await page.viewport(1440, 900);
});

const section = { name: "Checkout", x: 50, y: 80, w: 400, h: 300 };
const role = () => page.getByRole("switch", { name: "Wireframe section" });
it("edits a wireframe brief, rejects invalid sample data and reveals a proposal frame", async () => {
  const { project, selection } = await renderWhiteboard();
  const { id } = createSection(project, BOARD, section);
  const mobile = addBreakpoint(project, MOBILE).id!;
  createCollection(project, { name: "Theme" }, "system");
  const libraryId = "3b96ea15-405f-47b6-8547-66e9c2b51152";
  linkedLibrariesStore(project).set({
    components: [],
    tokens: [{ libraryId, name: "Commerce", tokens: {} }],
  });
  selection.set([id]);
  const node = project.boards.at(BOARD)!.record("nodes")!.at(id)!.y;
  const meta = () => readWireframe(node)!;
  await role().click();
  await expect.element(page.getByRole("button", { name: "Wireframe brief" })).toBeVisible();
  expect(document.querySelector(".nd-section[data-wireframe]")).toBeTruthy();
  const target = frame("frame0000001");
  const origin = {
    wireframeSectionId: id,
    proposalId: "first",
    screenKey: "Payment",
    detached: false,
    generatedAt: new Date().toISOString(),
  };
  addPage(
    project,
    {
      id: target.pageId,
      name: "Payment",
      sourceDocId: DocId.parse(crypto.randomUUID()),
      kind: "screen",
      deterministic: true,
      meta: { tags: [] },
      attachments: [],
      datasets: {},
      origin,
    },
    "system",
  );
  addNode(project, BOARD, target, "system");
  await page.getByRole("button", { name: "Wireframe brief" }).click();
  const fields = node.get("wireframe") as Y.Map<unknown>;
  const proposals = fields.get("proposals") as Y.Array<unknown>;
  project.doc.transact(
    () =>
      proposals.push([
        {
          id: "first",
          label: "A",
          createdAt: new Date().toISOString(),
          status: "active",
          pages: [{ screenKey: "Payment", pageId: target.pageId }],
        },
      ]),
    "agent",
  );
  const drawer = page.getByRole("dialog");
  await drawer.getByRole("radio", { name: "Mobile · 390" }).click();
  await drawer.getByText("Email", { exact: true }).click();
  await drawer.getByRole("textbox", { name: "Brief", exact: true }).fill("Checkout\nTwo steps");
  await drawer.getByRole("checkbox", { name: "Theme" }).click();
  await drawer.getByRole("checkbox", { name: "Commerce" }).click();
  const dataset = drawer.getByRole("textbox", { name: "Sample dataset (JSON)" });
  await dataset.fill('{"price":9}');
  for (const invalid of ["{", "[]", "null"]) {
    await dataset.fill(invalid);
    await expect.element(drawer.getByText("Enter a valid JSON object.")).toBeVisible();
    expect(meta().dataset).toEqual({ price: 9 });
  }
  await dataset.fill(JSON.stringify({ value: "€".repeat(22000) }));
  await expect.element(drawer.getByText(/64 KB/)).toBeVisible();
  expect(meta().dataset).toEqual({ price: 9 });
  await dataset.fill('{"price":10}');
  await expect.element(drawer.getByText(/64 KB/)).not.toBeInTheDocument();
  expect(meta()).toMatchObject({
    target: { breakpointId: mobile },
    pageKind: "email",
    brief: "Checkout\nTwo steps",
    tokenCollections: [],
    libraries: [libraryId],
    dataset: { price: 10 },
  });
  await expect.element(drawer.getByText("Active", { exact: true })).toBeVisible();
  await expect.element(drawer.getByText("Wireframe · Linked")).toBeVisible();
  project.pages.at(target.pageId)!.set("origin", { ...origin, detached: true }, "agent");
  await expect.element(drawer.getByText("HTML · Detached")).toBeVisible();
  await drawer.getByRole("button", { name: /Payment/ }).click();
  expect(selection.getSnapshot()).toEqual([target.id]);
});

it("disables marking for viewers", async () => {
  const { project, selection } = await renderWhiteboard([], { readOnly: true });
  selection.set([createSection(project, BOARD, section).id]);
  await expect.element(role()).toBeDisabled();
});

it("summarizes the MCP fallback screen live and copies the targeted read and prompt", async () => {
  const { project, selection } = await renderWhiteboard([], { mode: "focus", theme: "dark" });
  const { id } = createSection(project, BOARD, section);
  selection.set([id]);
  await role().click();
  await page.getByRole("button", { name: "Wireframe brief" }).click();
  const stats = () => document.querySelector(".wf-stats")?.textContent;
  await expect.poll(stats).toContain("0 blocks");
  const shape = createShape(project, BOARD, { shape: "rect", x: 100, y: 120, w: 100, h: 100 });
  adoptIntoSections(project, BOARD, [shape.id]);
  project.boards.at(BOARD)!.record("nodes")!.at(shape.id)!.y.set("text", "{{item}} {{item}}");
  await expect.poll(stats).toContain("1 block");
  await expect.poll(stats).toContain("1 placeholder");
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  try {
    await page.getByRole("button", { name: "Copy wireframe.read" }).click();
    expect(JSON.parse(write.mock.calls[0]![0])).toEqual({
      name: "wireframe.read",
      arguments: { projectId: TEST_PROJECT_ID, boardId: BOARD, sectionId: id },
    });
    await page.getByRole("button", { name: "Copy instructions" }).click();
    expect(write.mock.calls[1]![0]).toContain("per screen (main)");
  } finally {
    write.mockRestore();
  }
});
