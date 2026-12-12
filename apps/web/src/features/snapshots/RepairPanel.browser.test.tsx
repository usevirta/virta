import { Snapshot } from "@virta/schema";
import { projectWith } from "@virta/schema/ops/test-utils";
import { expect, it } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { RepairPanel } from "./RepairPanel";

it("discards a closed review and only commits the accepted proposals on save", async () => {
  await page.viewport(1440, 900);
  const project = projectWith([]);
  const snap = Snapshot.parse({
    id: "snap00000001",
    pageId: "page00000001",
    name: "Cart",
    actions: [{ t: "click", target: { vid: "abcd1234", fallback: { text: "Cart" } } }],
    repair: [{ actionIndex: 0, proposedVid: "abcd5678" }],
  });
  project.snapshots.set(snap.id, snap, "user");
  await render(<RepairPanel project={project} id={snap.id} editable />);
  const badge = page.getByRole("button", { name: "Needs repair" });
  await badge.click();
  await expect.element(page.getByText("abcd5678")).toBeVisible();
  await page.getByRole("button", { name: "Accept", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText("Healthy")).toBeVisible();
  expect(project.snapshots.get(snap.id)).toEqual(snap);
  await dialog.getByRole("button", { name: "Close", exact: true }).last().click();
  await badge.click();
  const save = dialog.getByRole("button", { name: "Save repaired snapshot" });
  await expect.element(dialog.getByText("Needs repair")).toBeVisible();
  await expect.element(save).toBeDisabled();
  await dialog.getByRole("button", { name: "Accept all proposals" }).click();
  await save.click();
  await expect.element(badge).not.toBeInTheDocument();
  expect(project.snapshots.get(snap.id)?.actions).toEqual([
    { t: "click", target: { vid: "abcd5678", fallback: { text: "Cart" } } },
  ]);
});
