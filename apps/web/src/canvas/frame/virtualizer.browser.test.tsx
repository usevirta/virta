import { NodeId } from "@virta/schema";
import { frame } from "@virta/schema/ops/test-utils";
import { describe, expect, inject, it, vi } from "vitest";
import { createCameraStore } from "../camera";
import { CameraContext } from "../camera-hooks";
import { inlineRuntimeDocument, PAGE, renderFrames } from "./frame-test-utils";
import { MAX_LIVE_FRAMES } from "./virtualizer";
import type { FrameEnv } from "./frame-env";

const runtime = vi.hoisted(() => ({ code: "" }));

vi.mock("./frame-env", () => {
  const env: FrameEnv = { compose: (input) => inlineRuntimeDocument(runtime.code, input) };
  return { useFrameEnv: (wanted: boolean) => (wanted ? env : null) };
});

runtime.code = inject("runtimeBundle");

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const iframes = () => document.querySelectorAll("iframe").length;

describe("frame virtualization", () => {
  it("keeps at most 30 live iframes with 40 frames on screen, none below 25% zoom", async () => {
    const camera = createCameraStore();
    camera.setViewport({ width: 1440, height: 900 });
    // 8 × 5 frames, all inside the 1440 × 900 canvas at 100%.
    const frames = Array.from({ length: 40 }, (_, index) =>
      frame(NodeId.parse(`frame${String(index).padStart(7, "0")}`), {
        pageId: PAGE,
        x: (index % 8) * 170 + 10,
        y: Math.floor(index / 8) * 170 + 10,
        w: 150,
        h: 120,
        viewport: { width: 150, height: 120 },
      }),
    );
    await renderFrames(frames, (_project, nodes) => (
      <CameraContext value={camera}>{nodes}</CameraContext>
    ));

    await expect.poll(iframes).toBe(MAX_LIVE_FRAMES);
    await sleep(200);
    expect(iframes()).toBe(MAX_LIVE_FRAMES);
    expect(document.querySelectorAll("[data-node-id]")).toHaveLength(40);

    camera.setCamera({ x: 0, y: 0, zoom: 0.2 });
    await expect.poll(iframes).toBe(0);
    camera.setCamera({ x: 0, y: 0, zoom: 1 });
    await expect.poll(iframes).toBe(MAX_LIVE_FRAMES);
  });
});
