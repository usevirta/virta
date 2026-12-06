/** `captureDocument` on a plain same-origin frame, checking the limits it enforces. */
import { forceState } from "@virta/snapshot";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CAPTURE_LIMITS, captureDocument, type CaptureLimits } from "./capture";
import { thumbnailSize } from "./protocol";

const frames: HTMLIFrameElement[] = [];

afterEach(() => {
  for (const frame of frames.splice(0)) frame.remove();
  vi.restoreAllMocks();
});

async function mount(body: string): Promise<Window> {
  const frame = document.createElement("iframe");
  frame.style.width = "200px";
  frame.style.height = "100px";
  frames.push(frame);
  const loaded = new Promise((resolve) => frame.addEventListener("load", resolve, { once: true }));
  frame.srcdoc = `<!doctype html><html><head><style>body { margin: 0 }</style></head><body>${body}</body></html>`;
  document.body.append(frame);
  await loaded;
  return frame.contentWindow!;
}

const capture = (win: Window, limits: Partial<CaptureLimits> = {}, signal?: AbortSignal) =>
  captureDocument(win, fetch, signal ?? new AbortController().signal, {
    ...CAPTURE_LIMITS,
    ...limits,
  });

async function pixel(url: string, x: number, y: number): Promise<number[]> {
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d")!;
  context.drawImage(image, 0, 0);
  return [...context.getImageData(x, y, 1, 1).data];
}

const CANVAS_PAGE = `<canvas id="c" width="10" height="10" style="display: block; width: 200px; height: 100px"></canvas>
  <script>
    const ctx = document.getElementById("c").getContext("2d");
    ctx.fillStyle = "rgb(0, 255, 0)";
    ctx.fillRect(0, 0, 10, 10);
  </script>`;

describe("captureDocument limits", () => {
  it("produces only a bounded bitmap, never the serialized DOM", async () => {
    const win = await mount(`<input type="hidden" value="hidden-secret"><p>text</p>`);
    const image = await capture(win);
    expect(image).not.toBeNull();
    expect(image).toMatch(/^data:image\/(webp|png);base64,/);
    expect(thumbnailSize(image)).toEqual({ width: 200, height: 100 });
  });

  it("scales tall documents down to the thumbnail pixel budget", async () => {
    const win = await mount("<p>tall</p>");
    win.frameElement?.setAttribute("style", "width: 1000px; height: 8000px");
    const size = thumbnailSize(await capture(win));
    expect(size).not.toBeNull();
    expect(size!.width * size!.height).toBeLessThanOrEqual(1024 * 4096);
  });

  it("captures nothing over the node, area or markup limits", async () => {
    const win = await mount("<div></div>".repeat(50));
    expect(await capture(win)).not.toBeNull();
    expect(await capture(win, { maxNodes: 20 })).toBeNull();
    expect(await capture(win, { maxArea: 200 * 100 - 1 })).toBeNull();
    expect(await capture(win, { maxSvgLength: 100 })).toBeNull();
  });

  it("gives up on large documents before copying or serializing anything", async () => {
    const win = await mount(`<p>${"x".repeat(5000)}</p><textarea></textarea>`);
    const { Node: FrameNode } = win as unknown as { Node: typeof Node };
    const clone = vi.spyOn(FrameNode.prototype, "cloneNode");
    const serialize = vi.spyOn(XMLSerializer.prototype, "serializeToString");
    expect(await capture(win, { maxSvgLength: 4000 })).toBeNull();
    expect(await capture(win, { maxNodes: 5 })).toBeNull();
    // Typed text counts too: the copy keeps form field values.
    const field = win.document.querySelector("textarea")!;
    field.value = "y".repeat(20_000);
    expect(await capture(win, { maxSvgLength: 20_000 })).toBeNull();
    expect(clone).not.toHaveBeenCalled();
    expect(serialize).not.toHaveBeenCalled();
    expect(await capture(win, { maxSvgLength: 100_000 })).not.toBeNull();
    expect(clone).toHaveBeenCalled();
  });

  it("leaves out media too large to decode", async () => {
    const win = await mount(CANVAS_PAGE);
    // The canvas holds 10 × 10 pixels.
    const left = await capture(win, { maxMediaPixels: 99 });
    expect(left).not.toBeNull();
    expect((await pixel(left!, 100, 50))[1]).toBeLessThan(200);
    const kept = await capture(win, { maxMediaPixels: 100 });
    expect((await pixel(kept!, 100, 50))[1]).toBeGreaterThan(240);
  });

  it("captures nothing once the deadline has passed", async () => {
    const win = await mount("<p>late</p>");
    const controller = new AbortController();
    const pending = capture(win, {}, controller.signal);
    controller.abort();
    expect(await pending).toBeNull();
  });

  it("inlines at most the allowed media", async () => {
    const win = await mount(CANVAS_PAGE);
    const green = await capture(win);
    expect((await pixel(green!, 100, 50))[1]).toBeGreaterThan(240);
    for (const limits of [{ maxMedia: 0 }, { maxMediaLength: 10 }]) {
      const left = await capture(win, limits);
      expect(left).not.toBeNull();
      expect((await pixel(left!, 100, 50))[1]).toBeLessThan(200);
    }
  });
});

describe("captureDocument styles", () => {
  it("shows a state forced by a snapshot, whose rules live in an adopted sheet", async () => {
    const win = await mount(
      "<style>button { display: block; width: 200px; height: 100px; border: 0; background: rgb(0, 0, 255) }" +
        " button:hover { background: rgb(255, 0, 0) }</style><button></button>",
    );
    forceState(win.document.querySelector("button")!, { states: ["hover"] });
    const image = await capture(win);
    const [red, green, blue] = await pixel(image!, 20, 20);
    // Red, as the forced hover paints it, not the blue of the default state (lossy encoding).
    expect(red).toBeGreaterThan(240);
    expect(blue).toBeLessThan(20);
    expect(green).toBeLessThan(20);
  });
});
