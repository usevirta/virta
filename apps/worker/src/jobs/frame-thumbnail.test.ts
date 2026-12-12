import { frameThumbnailPayload, thumbnailJobOptions } from "@virta/schema/queues";
import { expect, it, vi } from "vitest";
import { renderThumbnail } from "./frame-thumbnail";
import type { ComposeEditorFrameInput } from "@virta/render";

const input: ComposeEditorFrameInput = {
  mode: "editor",
  renderOrigin: "https://render.example",
  runtimeVersion: "0000000000000001",
  source: { html: "<p>Hello</p>", css: "", js: "", managedCss: "" },
};
const viewport = { width: 100, height: 80, autoHeight: false };
const assets = { signed: new Map<string, string>(), versions: [] };
it("reuses unchanged images and renders changed sources or viewports", async () => {
  const storage = {
    head: vi.fn(() => Promise.resolve({ size: 3, mime: "image/png", sha256: undefined })),
    put: vi.fn(() => Promise.resolve()),
  };
  const capture = vi.fn(() => Promise.resolve({ png: Buffer.from("png"), error: null }));
  const render = (
    frame: ComposeEditorFrameInput,
    size = viewport,
    previous?: { objectKey: string; renderError: string | null },
  ) => renderThumbnail(storage, "thumbs/ws/project/frame", frame, size, assets, previous, capture);
  const first = await render(input);
  expect(await render(input, viewport, first)).toEqual(first);
  expect(capture).toHaveBeenCalledTimes(1);
  expect(
    (
      await render(
        { ...input, source: { ...input.source, css: "p{display:none}" } },
        viewport,
        first,
      )
    ).objectKey,
  ).not.toBe(first.objectKey);
  expect((await render(input, { ...viewport, width: 200 }, first)).objectKey).not.toBe(
    first.objectKey,
  );
  expect(storage.put).toHaveBeenCalledTimes(3);
});

it("coalesces reads, bounds the delay for continuous changes and keeps an update arriving during capture", () => {
  const payload = frameThumbnailPayload.parse({
    rootDocId: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    frameId: "frame0000001",
  });
  const read = thumbnailJobOptions(payload);
  const changed = thumbnailJobOptions(payload);
  expect(read.deduplication.id).toBe(changed.deduplication.id);
  expect(read.deduplication.replace).toBe(false);
  expect(changed.deduplication).toMatchObject({ replace: false, keepLastIfActive: true });
  expect(changed.delay).toBeLessThanOrEqual(10_000);
  expect(
    thumbnailJobOptions({ ...payload, rootDocId: "ffffffff-ffff-4fff-8fff-ffffffffffff" })
      .deduplication.id,
  ).not.toBe(changed.deduplication.id);
});
