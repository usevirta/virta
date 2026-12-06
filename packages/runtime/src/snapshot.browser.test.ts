/**
 * Snapshot replay by the built runtime bundle in sandboxed srcdoc frames (M6-06): the snapshot
 * comes composed on `<html>`, the outcome goes back as `snapshotReady` or `snapshotError`.
 */
import { afterEach, describe, expect, inject, it, vi } from "vitest";
import { hostMessage, postToFrame, readFrameMessage, SNAPSHOT_ATTRIBUTE } from "./protocol";
import { readSnapshotConfig, startSnapshot } from "./snapshot";
import type { FrameMessage, SnapshotConfig } from "./protocol";

const bundle = inject("runtimeBundle").replace(/<\/(script)/gi, "<\\/$1");
const FRAME_ID = "frame-1";

/** Page script answering `probe` messages with what `state()` returns. */
const probe = (state: string) =>
  `<script>addEventListener("message", (event) => { if (event.data === "probe") parent.postMessage({ probe: ${state} }, "*"); });</script>`;

interface Frame {
  messages: FrameMessage[];
  probes: unknown[];
  probe(): void;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

function mount(body: string, config?: SnapshotConfig): Frame {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-scripts allow-forms");
  const frame: Frame = {
    messages: [],
    probes: [],
    probe: () => iframe.contentWindow?.postMessage("probe", "*"),
  };
  const onMessage = (event: MessageEvent) => {
    if (event.source !== iframe.contentWindow) return;
    const data: unknown = event.data;
    if (typeof data === "object" && data !== null && "probe" in data) {
      frame.probes.push(data.probe);
      return;
    }
    const message = readFrameMessage(event, { source: iframe.contentWindow, frameId: FRAME_ID });
    if (!message) return;
    frame.messages.push(message);
    if (message.type === "ready")
      postToFrame(iframe.contentWindow!, hostMessage(FRAME_ID, { type: "init" }));
  };
  window.addEventListener("message", onMessage);
  const attribute = config
    ? ` ${SNAPSHOT_ATTRIBUTE}="${escapeAttribute(JSON.stringify(config))}"`
    : "";
  iframe.srcdoc = `<!doctype html><html${attribute}><head><meta charset="utf-8"><script>${bundle}</script></head><body>${body}</body></html>`;
  document.body.append(iframe);
  cleanups.push(() => {
    window.removeEventListener("message", onMessage);
    iframe.remove();
  });
  return frame;
}

const outcomes = (frame: Frame) =>
  frame.messages.filter((m) => m.type === "snapshotReady" || m.type === "snapshotError");

async function probed(frame: Frame): Promise<unknown> {
  const before = frame.probes.length;
  frame.probe();
  await vi.waitFor(() => expect(frame.probes.length).toBeGreaterThan(before));
  return frame.probes.at(-1);
}

describe("snapshot replay in the frame", () => {
  it("replays the snapshot after load and reports the size and repairs", async () => {
    const frame = mount(
      `<script>window.seen = document.documentElement.getAttribute("${SNAPSHOT_ATTRIBUTE}");</script>` +
        '<input type="checkbox" data-vid="aaaaaaaa"><button data-vid="bbbbbbbb">Save</button>' +
        probe("{ checked: document.querySelector('input').checked, seen: window.seen }"),
      {
        seed: "snap0001",
        deterministic: false,
        actions: [
          { t: "check", target: { vid: "aaaaaaaa" }, checked: true },
          { t: "click", target: { vid: "gone0000", fallback: { text: "Save" } } },
        ],
      },
    );
    await vi.waitFor(() => expect(outcomes(frame)).toHaveLength(1));
    const [ready] = outcomes(frame);
    expect(ready).toMatchObject({
      type: "snapshotReady",
      frameId: FRAME_ID,
      repairs: [{ actionIndex: 1, proposedVid: "bbbbbbbb" }],
    });
    expect(ready?.type === "snapshotReady" && ready.size.width > 0).toBe(true);
    // Page scripts never see the snapshot attribute.
    expect(await probed(frame)).toEqual({ checked: true, seen: null });
  });

  it("stops at a broken target and reports its index", async () => {
    const frame = mount(
      '<input type="checkbox" data-vid="aaaaaaaa"><input type="checkbox" data-vid="cccccccc">' +
        probe("[...document.querySelectorAll('input')].map((input) => input.checked)"),
      {
        seed: "snap0002",
        deterministic: false,
        actions: [
          { t: "check", target: { vid: "aaaaaaaa" }, checked: true },
          { t: "click", target: { vid: "zzzzzzzz" } },
          { t: "check", target: { vid: "cccccccc" }, checked: true },
        ],
      },
    );
    await vi.waitFor(() => expect(outcomes(frame)).toHaveLength(1));
    expect(outcomes(frame)[0]).toMatchObject({
      type: "snapshotError",
      actionIndex: 1,
      reason: "target not found: zzzzzzzz",
      repairs: [],
    });
    // The frame keeps the state reached before the broken action.
    expect(await probed(frame)).toEqual([true, false]);
  });

  it("renders a deterministic page identically, then gives it real time back", async () => {
    const page =
      '<p id="out"></p><script>document.getElementById("out").textContent = `${Math.random()} ${Date.now()}`;</script>' +
      `<script>addEventListener("message", (event) => {
        if (event.data !== "probe") return;
        setTimeout(() => parent.postMessage({ probe: document.getElementById("out").textContent }, "*"), 20);
      });</script>`;
    const config: SnapshotConfig = { seed: "snap0003", deterministic: true, actions: [] };
    const values: unknown[] = [];
    for (let run = 0; run < 2; run++) {
      const frame = mount(page, config);
      await vi.waitFor(() => expect(outcomes(frame)).toHaveLength(1));
      // The page's timer fires on its own: the virtual clock was released.
      values.push(await probed(frame));
    }
    expect(values[0]).toMatch(/^0\.\d+ \d+$/);
    expect(values[1]).toBe(values[0]);
  });

  it("replays nothing and reports nothing without a snapshot", async () => {
    const frame = mount(probe("document.readyState"));
    await vi.waitFor(() => expect(frame.messages.map((m) => m.type)).toContain("size"));
    expect(await probed(frame)).toBe("complete");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(outcomes(frame)).toEqual([]);
  });
});

describe("readSnapshotConfig", () => {
  const read = (value: string | null) => {
    const doc = document.implementation.createHTMLDocument();
    if (value !== null) doc.documentElement.setAttribute(SNAPSHOT_ATTRIBUTE, value);
    const config = readSnapshotConfig(doc);
    expect(doc.documentElement.hasAttribute(SNAPSHOT_ATTRIBUTE)).toBe(false);
    return config;
  };

  it("reads and removes the config", () => {
    const config = { seed: "s", deterministic: true, actions: [{ t: "future", x: 1 }] };
    expect(read(JSON.stringify(config))).toEqual(config);
    expect(read(null)).toBeNull();
  });

  it("rejects malformed configs", () => {
    expect(read("{")).toBeNull();
    expect(read("[]")).toBeNull();
    expect(read('{"seed":1,"deterministic":true,"actions":[]}')).toBeNull();
  });
});

describe("startSnapshot", () => {
  it("reports a failure to prepare the replay and lets the runtime go on", async () => {
    const doc = document.implementation.createHTMLDocument();
    doc.documentElement.setAttribute(
      SNAPSHOT_ATTRIBUTE,
      JSON.stringify({ seed: "s", deterministic: true, actions: [] }),
    );
    // A window whose `Math.random` cannot be replaced: determinism cannot be installed.
    const win = {
      document: doc,
      Date,
      Math: Object.freeze(Object.create(Math) as Math),
      performance,
      setTimeout,
      setInterval,
      clearTimeout,
      clearInterval,
      requestAnimationFrame,
      cancelAnimationFrame,
      MessageChannel,
    } as unknown as Window;
    const posted: unknown[] = [];
    let started: Promise<void> | undefined;
    expect(() => {
      started = startSnapshot(win, (body) => posted.push(body));
    }).not.toThrow();
    await started;
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ type: "snapshotError", actionIndex: null, repairs: [] });
  });
});
