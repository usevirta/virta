import { describe, expect, inject, it, vi } from "vitest";
import { apiClient } from "../../app/api-client";
import { createCameraStore } from "../camera";
import { CameraContext } from "../camera-hooks";
import {
  FRAME,
  inlineRuntimeDocument,
  PAGE,
  renderFrame,
  SOURCE,
  TEST_SCOPE,
} from "./frame-test-utils";
import { FRAME_SANDBOX } from "./FrameHost";
import { thumbnailCache } from "./thumbnail-cache";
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

/** RGBA of the pixel at the center of an image data URL. */
async function centerPixel(url: string | null): Promise<number[]> {
  if (!url) return [];
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  context?.drawImage(image, 0, 0);
  const data = context?.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data;
  return data ? [...data] : [];
}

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

  it("stays live while only the content overflowing an unclipped frame is on screen", async () => {
    const camera = createCameraStore();
    camera.setViewport({ width: 1000, height: 400 });
    // The card covers board y 60..260; the page paints down to 60 + 1500.
    const { collab, write, iframe } = await renderFrame(
      { h: 200, viewport: { width: 400, height: 200 }, clip: false },
      (_project, nodes) => <CameraContext value={camera}>{nodes}</CameraContext>,
    );
    await expect.poll(() => collab.subdoc(SOURCE)).toBeDefined();
    write({ html: '<div style="height: 1500px"></div>' });
    await expect.poll(() => iframe()?.style.height, { timeout: 5000 }).toBe("1500px");

    // Panned down so the screen shows board y 800..1200: only the overflow.
    camera.setCamera({ x: 0, y: -800, zoom: 1 });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(iframe()).not.toBeNull();
    // Further down, past the overflow, the frame is unloaded.
    camera.setCamera({ x: 0, y: -1700, zoom: 1 });
    await expect.poll(iframe).toBeNull();
  });

  it("loads the server preview for a visible frame never opened live", async () => {
    const camera = createCameraStore();
    camera.setViewport({ width: 1440, height: 900 });
    camera.setCamera({ x: 0, y: 0, zoom: 0.2 });
    const url = "https://storage.example/thumbs/test/hash.png";
    const get = vi.spyOn(apiClient, "json").mockResolvedValue({ url, revision: "hash" });
    try {
      const { card, iframe, collab } = await renderFrame(
        { viewport: { width: 317, height: 201 } },
        (_project, nodes) => <CameraContext value={camera}>{nodes}</CameraContext>,
      );
      await expect.poll(() => card()?.querySelector("img.fr-thumb")?.getAttribute("src")).toBe(url);
      expect(iframe()).toBeNull();
      expect(collab.subdoc(SOURCE)).toBeUndefined();
      expect(get).toHaveBeenCalledWith(
        "GET",
        `/projects/${TEST_SCOPE.projectId}/frames/${FRAME}/thumbnail`,
        expect.anything(),
      );
    } finally {
      get.mockRestore();
    }
  });

  it("shows the captured thumbnail once the iframe is unloaded", async () => {
    const camera = createCameraStore();
    camera.setViewport({ width: 1440, height: 900 });
    const { collab, write, iframe } = await renderFrame(
      { h: 300, viewport: { width: 400, height: 300 } },
      (_project, nodes) => <CameraContext value={camera}>{nodes}</CameraContext>,
    );
    await expect.poll(() => collab.subdoc(SOURCE)).toBeDefined();
    write({
      css: "body { margin: 0 }",
      html: '<div style="height: 300px; background: rgb(255, 0, 0)"></div>',
    });
    const slot = {
      ...TEST_SCOPE,
      pageId: PAGE,
      snapshotId: null,
      viewport: { width: 400, height: 300 },
    };
    // The runtime captures the page once it is idle.
    const isRed = (pixel: number[]) =>
      pixel.length === 4 && pixel[0]! > 240 && pixel[1]! < 16 && pixel[2]! < 16;
    await expect
      .poll(async () => isRed(await centerPixel(thumbnailCache.get(slot))), { timeout: 10_000 })
      .toBe(true);
    const captured = thumbnailCache.get(slot);

    // Below 25% zoom the frame is unloaded and shows the thumbnail instead.
    camera.setCamera({ x: 0, y: 0, zoom: 0.2 });
    await expect.poll(iframe).toBeNull();
    const thumbnail = document.querySelector<HTMLImageElement>(
      `[data-node-id=${FRAME}] img.fr-thumb`,
    );
    expect(thumbnail?.getAttribute("src")).toBe(captured);
    expect(thumbnail?.style.width).toBe("400px");
    expect(thumbnail?.style.height).toBe("300px");
  });
});
