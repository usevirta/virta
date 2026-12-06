import { addPage, DocId, NodeId, PageId, type ProjectDocAccessor } from "@virta/schema";
import { createSnapshot, readPageSnapshots, setFrameSnapshot } from "@virta/schema/ops";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { ThemeProvider } from "../../ui";
import { FrameSnapshot, FrameSnapshotProp } from "./FrameSnapshot";

const PAGE = PageId.parse("page00000001");
const A = NodeId.parse("frame0000001");
const B = NodeId.parse("frame0000002");

function setupProject(): ProjectDocAccessor {
  const project = projectWith([
    frame(A, { pageId: PAGE, name: "Cart" }),
    frame(B, { pageId: PAGE, name: "Cart mobile", x: 600 }),
  ]);
  addPage(
    project,
    {
      id: PAGE,
      name: "Cart",
      sourceDocId: DocId.parse(crypto.randomUUID()),
      meta: { tags: [] },
      attachments: [],
      datasets: {},
      kind: "screen",
      deterministic: true,
    },
    "system",
  );
  return project;
}

async function setup(options: { readOnly?: boolean } = {}) {
  const project = setupProject();
  const empty = createSnapshot(project, { pageId: PAGE, name: "Empty cart" });
  const promo = createSnapshot(project, {
    pageId: PAGE,
    name: "Promo applied",
    actions: [
      { t: "type", target: { vid: "a1b2c3d4" }, text: "SAVE10" },
      { t: "click", target: { vid: "b1b2c3d4" } },
    ],
  });
  if (!empty || !promo) throw new Error("snapshots not created");
  const readOnly = options.readOnly ?? false;
  // The Snapshot row lives in the Frame section, the list in its own section below.
  await render(
    <ThemeProvider>
      <FrameSnapshotProp project={project} boardId={BOARD} frameId={A} readOnly={readOnly} />
      <FrameSnapshot project={project} boardId={BOARD} frameId={A} readOnly={readOnly} />
    </ThemeProvider>,
  );
  return { project, empty, promo };
}

const snapshotOf = (project: ProjectDocAccessor, id: NodeId) =>
  project.boards.at(BOARD)?.record("nodes")?.at(id)?.y.get("snapshotId");
const names = (project: ProjectDocAccessor) =>
  readPageSnapshots(project, PAGE).map((snapshot) => snapshot.name);

describe("FrameSnapshot", () => {
  it("lists the page's snapshots and selects one or the default state for the frame", async () => {
    const { project, promo } = await setup();
    const select = page.getByRole("combobox", { name: "Snapshot" });
    await expect.element(select).toHaveValue("");
    await expect
      .element(page.getByRole("option", { name: "Promo applied · 2 steps" }))
      .toBeInTheDocument();
    await expect.element(page.getByText("empty")).toBeVisible();

    await userEvent.selectOptions(select, promo.id);
    expect(snapshotOf(project, A)).toBe(promo.id);
    await userEvent.selectOptions(select, "");
    expect(snapshotOf(project, A)).toBeNull();

    await page.getByText("Promo applied", { exact: true }).click();
    expect(snapshotOf(project, A)).toBe(promo.id);
    await expect.element(select).toHaveValue(promo.id);
  });

  it("creates, renames and reorders snapshots", async () => {
    const { project } = await setup();
    await page.getByRole("button", { name: "New snapshot" }).click();
    expect(names(project)).toEqual(["Empty cart", "Promo applied", "State 3"]);
    // A new snapshot is shown in the frame right away.
    const created = readPageSnapshots(project, PAGE)[2]?.id;
    expect(snapshotOf(project, A)).toBe(created);
    await expect.element(page.getByRole("combobox", { name: "Snapshot" })).toHaveValue(created);

    await page.getByRole("button", { name: "Rename State 3" }).click();
    const name = page.getByLabelText("Snapshot name");
    await expect.element(name).toHaveValue("State 3");
    await userEvent.fill(name, "Checkout error");
    await userEvent.keyboard("{Enter}");
    expect(names(project)).toEqual(["Empty cart", "Promo applied", "Checkout error"]);

    await page.getByRole("button", { name: "Move Checkout error up" }).click();
    expect(names(project)).toEqual(["Empty cart", "Checkout error", "Promo applied"]);
    await page.getByRole("button", { name: "Move Empty cart down" }).click();
    expect(names(project)).toEqual(["Checkout error", "Empty cart", "Promo applied"]);

    await page.getByRole("button", { name: "Rename Promo applied" }).click();
    await userEvent.fill(page.getByLabelText("Snapshot name"), "Promo code");
    await userEvent.keyboard("{Escape}");
    expect(names(project)).toContain("Promo applied");
  });

  it("deletes a snapshot, sending the frames that show it back to the default state", async () => {
    const { project, promo } = await setup();
    setFrameSnapshot(project, BOARD, A, promo.id);
    setFrameSnapshot(project, BOARD, B, promo.id);
    await page.getByRole("button", { name: "Delete Promo applied" }).click();
    const dialog = page.getByRole("dialog", { name: "Delete snapshot “Promo applied”?" });
    await expect.element(dialog).toBeVisible();
    await expect
      .element(dialog.getByText("2 frames show this snapshot.", { exact: false }))
      .toBeVisible();
    await expect
      .element(dialog.getByRole("list", { name: "Frames showing the snapshot" }))
      .toHaveTextContent("CartCart mobile");
    await dialog.getByRole("button", { name: "Delete snapshot" }).click();
    expect(project.snapshots.has(promo.id)).toBe(false);
    expect(snapshotOf(project, A)).toBeNull();
    expect(snapshotOf(project, B)).toBeNull();
    await expect.element(page.getByRole("combobox", { name: "Snapshot" })).toHaveValue("");
  });

  it("can delete the frames showing the snapshot instead", async () => {
    const { project, promo } = await setup();
    setFrameSnapshot(project, BOARD, B, promo.id);
    await page.getByRole("button", { name: "Delete Promo applied" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("radio", { name: "Delete the frame" }).click();
    await dialog.getByRole("button", { name: "Delete snapshot" }).click();
    const nodes = project.boards.at(BOARD)?.record("nodes");
    expect(nodes?.has(B)).toBe(false);
    expect(nodes?.has(A)).toBe(true);
  });

  it("closes the delete dialog when the snapshot is deleted meanwhile, for good", async () => {
    const { project, promo } = await setup();
    await page.getByRole("button", { name: "Delete Promo applied" }).click();
    await expect.element(page.getByRole("dialog")).toBeVisible();
    const saved = project.snapshots.get(promo.id);
    if (!saved) throw new Error("snapshot missing");
    project.snapshots.delete(promo.id, "system");
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    // The peer undoes the delete: the dialog does not come back on its own.
    project.snapshots.set(promo.id, saved, "system");
    await expect.element(page.getByText("Promo applied", { exact: true })).toBeVisible();
    expect(page.getByRole("dialog").query()).toBeNull();
  });

  it("shows the default state for a frame whose snapshot is gone", async () => {
    const { project, promo } = await setup();
    setFrameSnapshot(project, BOARD, A, promo.id);
    project.snapshots.delete(promo.id, "system");
    await expect.element(page.getByRole("combobox", { name: "Snapshot" })).toHaveValue("");
    expect(snapshotOf(project, A)).toBe(promo.id);
  });

  it("lets viewers see the snapshot but not change it", async () => {
    await setup({ readOnly: true });
    await expect.element(page.getByRole("combobox", { name: "Snapshot" })).toBeDisabled();
    expect(page.getByRole("button", { name: "New snapshot" }).query()).toBeNull();
    expect(page.getByRole("button", { name: "Delete Promo applied" }).query()).toBeNull();
  });
});
