import { recordedTake } from "@virta/snapshot/editing";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { RecorderPanel } from "./RecorderPanel";
import type { FrameHostState } from "../../../canvas/frame/FrameHost";
import type { FrameSnapshot } from "@virta/render/parts";

const click = { t: "click" as const, target: { fallback: { text: "Cart" } } };
async function setup(saved = true) {
  await page.viewport(1440, 900);
  let receive!: (state: FrameHostState) => void;
  let preview!: FrameSnapshot;
  let stopping = false;
  const save = vi.fn(() => saved);
  await render(
    <RecorderPanel
      initial={undefined}
      deterministic
      frameName="Cart"
      baseName="Default"
      close={() => undefined}
      save={save}
    >
      {(snapshot, stop, listener) => {
        receive = listener;
        preview = snapshot;
        stopping = stop;
        return null;
      }}
    </RecorderPanel>,
  );
  const publish = (recording: FrameHostState["recording"]) =>
    receive({
      height: null,
      capped: false,
      errors: [],
      suppressed: 0,
      navigated: false,
      rects: null,
      recording,
    });
  publish({ active: true, truncated: false, actions: [click] });
  await page.getByLabelText("Snapshot name").fill("Checkout");
  const button = page.getByRole("button", { name: "Save as snapshot" });
  await button.click();
  expect(stopping).toBe(true);
  expect(save).not.toHaveBeenCalled();
  return { publish, save, seed: preview.seed, button };
}

it("waits for the stop acknowledgement and saves the flushed action with the preview seed", async () => {
  const { publish, save, seed } = await setup();
  const scroll = { t: "scroll" as const, x: 0, y: 300 };
  publish({ active: false, truncated: false, actions: [click, scroll] });
  expect(save).toHaveBeenCalledWith("Checkout", recordedTake.parse([click, scroll]), seed);
});

it("pauses after five seconds without an acknowledgement and lets the user review and save", async () => {
  const { save, button, seed } = await setup();
  await expect
    .element(page.getByRole("alert").filter({ hasText: /Recording paused without confirmation/ }), {
      timeout: 7000,
    })
    .toBeVisible();
  expect(save).not.toHaveBeenCalled();
  await button.click();
  expect(save).toHaveBeenCalledWith("Checkout", [click], seed);
}, 10000);

it("reports a reload during save and keeps the last captured actions for retry", async () => {
  const { publish, save, button, seed } = await setup();
  publish(null);
  await expect
    .element(page.getByRole("alert").filter({ hasText: /The frame reloaded before saving/ }))
    .toBeVisible();
  expect(save).not.toHaveBeenCalled();
  await button.click();
  expect(save).toHaveBeenCalledWith("Checkout", [click], seed);
});

it("shows an error when the snapshot could not be saved", async () => {
  const { publish, button } = await setup(false);
  publish({ active: false, truncated: false, actions: [click] });
  await expect.element(page.getByText(/Could not save the snapshot/)).toBeVisible();
  await expect.element(button).toBeEnabled();
});
