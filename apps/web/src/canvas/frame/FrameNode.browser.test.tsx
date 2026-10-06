import { describe, expect, inject, it, vi } from "vitest";
import { inlineRuntimeDocument, renderFrame, SOURCE } from "./frame-test-utils";
import { FRAME_SANDBOX } from "./FrameHost";
import type { FrameEnv } from "./frame-env";

const runtime = vi.hoisted(() => ({ code: "" }));

// Frames load the real runtime bundle, inlined instead of fetched from a render origin. The
// environment is one object for the session, as in the app.
vi.mock("./frame-env", () => {
  const env: FrameEnv = { compose: (input) => inlineRuntimeDocument(runtime.code, input) };
  return { useFrameEnv: (wanted: boolean) => (wanted ? env : null) };
});

runtime.code = inject("runtimeBundle");

const cardHeight = (card: HTMLElement | null) => Number.parseFloat(card?.style.height ?? "0");

describe("FrameNode", () => {
  it("renders the page in a sandboxed iframe without allow-same-origin", async () => {
    const { iframe, screen } = await renderFrame();
    await expect.poll(iframe).not.toBeNull();
    const sandbox = iframe()?.getAttribute("sandbox") ?? "";
    expect(sandbox).toBe(FRAME_SANDBOX);
    expect(sandbox.split(/\s+/)).not.toContain("allow-same-origin");
    expect(iframe()?.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(iframe()?.style.width).toBe("400px");
    await expect.element(screen.getByText("Pricing")).toBeVisible();
    await expect.element(screen.getByText("Default")).toBeVisible();
    await expect.element(screen.getByText("Custom 400")).toBeVisible();
  });

  it("follows the measured height of an auto height frame as the content grows", async () => {
    const { collab, write, card, node } = await renderFrame({
      h: 100,
      viewport: { width: 400, height: "auto" },
    });
    await expect.poll(() => collab.subdoc(SOURCE)).toBeDefined();

    // An html edit reloads the document, which reports its height.
    write({ html: '<div id="box" style="height: 240px"></div>' });
    await expect.poll(() => cardHeight(card()), { timeout: 5000 }).toBe(240);

    // Content growing inside the page, without any edit.
    write({
      js: "setTimeout(() => { document.getElementById('box').style.height = '900px'; }, 200);",
    });
    await expect.poll(() => cardHeight(card()), { timeout: 5000 }).toBe(900);
    // Nobody holds the page lock here: the height is shown locally, never written.
    expect(node.get("h")).toBe(100);
  });

  it("keeps a fixed height and lets content overflow only without clip", async () => {
    const { collab, write, card, iframe } = await renderFrame({
      h: 200,
      viewport: { width: 400, height: 200 },
      clip: false,
    });
    await expect.poll(() => collab.subdoc(SOURCE)).toBeDefined();
    write({ html: '<div style="height: 500px"></div>' });
    await expect.poll(() => iframe()?.style.height, { timeout: 5000 }).toBe("500px");
    expect(card()?.style.height).toBe("");
    expect(card()?.querySelector(".nd-frame__body--overflow")).not.toBeNull();
  });
});
