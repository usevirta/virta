import {
  frameThumbnailPayload,
  thumbnailJobOptions,
  thumbnailCoolingDown,
} from "@virta/schema/queues";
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
  expect((await render({ ...input, allowFrames: true }, viewport, first)).objectKey).not.toBe(
    first.objectKey,
  );
  expect(capture).toHaveBeenLastCalledWith(expect.objectContaining({ allowFrames: true }));
  expect(storage.put).toHaveBeenCalledTimes(4);
});

it("keys replay actions and seed separately and preserves a recorded failure on a hit", async () => {
  const storage = {
    head: vi.fn(() => Promise.resolve({ size: 3, mime: "image/png", sha256: undefined })),
    put: vi.fn(() => Promise.resolve()),
  };
  const capture = vi.fn(() =>
    Promise.resolve({ png: Buffer.from("png"), error: "target_missing" }),
  );
  const snapshot = { deterministic: true, seed: "first", actions: [] };
  const frame = { ...input, snapshot };
  const render = (
    value: ComposeEditorFrameInput,
    previous?: { objectKey: string; renderError: string | null },
  ) =>
    renderThumbnail(storage, "thumbs/ws/project/frame", value, viewport, assets, previous, capture);
  const first = await render(frame);
  expect((await render(frame, first)).renderError).toBe("target_missing");
  expect(capture).toHaveBeenCalledTimes(1);
  expect(
    (await render({ ...frame, snapshot: { ...snapshot, seed: "second" } }, first)).objectKey,
  ).not.toBe(first.objectKey);
  expect(
    (await render({ ...frame, snapshot: { ...snapshot, actions: [{ t: "futureAction" }] } }, first))
      .objectKey,
  ).not.toBe(first.objectKey);
});

it("allows the same snapshot bundle URL that the frame loads for a trailing-slash origin", async () => {
  const snapshotEngine = { version: "0123456789abcdef", integrity: "sha384-" + "A".repeat(64) };
  const frame = {
    ...input,
    renderOrigin: input.renderOrigin + "/",
    snapshot: { deterministic: true, seed: "first", actions: [] },
    snapshotEngine,
  };
  const storage = { head: vi.fn(), put: vi.fn() };
  await renderThumbnail(storage, "thumbs/frame", frame, viewport, assets, undefined, (capture) => {
    const url = input.renderOrigin + "/runtime/snapshot/" + snapshotEngine.version + ".js";
    expect(capture.snapshot).toBe(true);
    expect(capture.html).toContain(`src="${url}"`);
    expect(capture.resources.has(url)).toBe(true);
    return Promise.resolve({ png: Buffer.from("png"), error: null });
  });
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

it("backs off failures exponentially up to an hour", () => {
  const failedAt = new Date(0);
  for (const [failureCount, ms] of [
    [1, 30000],
    [2, 60000],
    [20, 3600000],
  ] as const) {
    expect(thumbnailCoolingDown({ failedAt, failureCount }, ms - 1)).toBe(true);
    expect(thumbnailCoolingDown({ failedAt, failureCount }, ms)).toBe(false);
  }
  expect(thumbnailCoolingDown({ failedAt: null, failureCount: 0 })).toBe(false);
});

it("retries transient replay hits with a bounded burst and recovers after cooldown", async () => {
  const storage = {
    head: () => Promise.resolve({ size: 3, mime: "image/png", sha256: undefined }),
    put: () => Promise.resolve(),
  };
  const capture = vi.fn(() => Promise.resolve({ png: Buffer.from("png"), error: null }));
  const render = (previous?: Parameters<typeof renderThumbnail>[5]) =>
    renderThumbnail(storage, "thumbs/frame", input, viewport, assets, previous, capture);
  const first = await render();
  const timeout = { ...first, renderError: "snapshot_timeout", failedAt: new Date() };
  expect(
    (await render({ ...timeout, failureCount: 1, failedAt: new Date(Date.now() - 31000) }))
      .renderError,
  ).toBeNull();
  expect((await render({ ...timeout, failureCount: 3 })).renderError).toBe("snapshot_timeout");
  expect(capture).toHaveBeenCalledTimes(2);
  expect(
    (await render({ ...timeout, failureCount: 3, failedAt: new Date(0) })).renderError,
  ).toBeNull();
});
