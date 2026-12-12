/**
 * Snapshot replay by the built runtime and snapshot engine bundles in sandboxed srcdoc frames
 * (M6-06, M6-08): the snapshot comes composed on `<html>`, the engine before the runtime, the
 * outcome goes back as `snapshotReady` or `snapshotError`.
 */
import { prepareSnapshot, refreshPseudoRules } from "@virta/snapshot";
import { afterEach, describe, expect, inject, it, vi } from "vitest";
import { hostMessage, postToFrame, readFrameMessage, SNAPSHOT_ATTRIBUTE } from "./protocol";
import { createRecorder } from "./recorder";
import { readSnapshotConfig, startSnapshot } from "./snapshot";
import type { SnapshotEngine } from "./engine-api";
import type { FrameMessage, HostMessageBody, SnapshotConfig } from "./protocol";

const bundle = inject("runtimeBundle").replace(/<\/(script)/gi, "<\\/$1");
const engineBundle = inject("snapshotEngineBundle").replace(/<\/(script)/gi, "<\\/$1");
const engine: SnapshotEngine = { prepareSnapshot, refreshPseudoRules, createRecorder };
const FRAME_ID = "frame-1";

/** Page script answering `probe` messages with what `state()` returns. */
const probe = (state: string) =>
  `<script>addEventListener("message", (event) => { if (event.data === "probe") parent.postMessage({ probe: ${state} }, "*"); });</script>`;

interface Frame {
  messages: FrameMessage[];
  probes: unknown[];
  probe(): void;
  send(body: HostMessageBody): void;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function escapeAttribute(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
}

/** Mounts a frame; with a config, the engine comes first unless `withEngine` is false. */
function mount(body: string, config?: SnapshotConfig, withEngine = true): Frame {
  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-scripts allow-forms");
  const frame: Frame = {
    messages: [],
    probes: [],
    probe: () => iframe.contentWindow?.postMessage("probe", "*"),
    send: (message) => {
      postToFrame(iframe.contentWindow!, hostMessage(FRAME_ID, message));
    },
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
  const engineScript = config && withEngine ? `<script>${engineBundle}</script>` : "";
  iframe.srcdoc = `<!doctype html><html${attribute}><head><meta charset="utf-8">${engineScript}<script>${bundle}</script></head><body>${body}</body></html>`;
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

  it.each([
    ['<input type="password" data-vid="aaaaaaaa">', { vid: "aaaaaaaa" }],
    [
      '<textarea id="code" autocomplete="section-login ONE-TIME-CODE"></textarea>',
      { vid: "gone0000", fallback: { css: "#code" } },
    ],
  ] as const)("rejects recording into resolved secret fields %s", async (html, target) => {
    const frame = mount(html + probe("document.querySelector('input,textarea').value"), {
      seed: "snap0001",
      deterministic: false,
      rejectSecretFields: true,
      actions: [{ t: "type", target, text: "123456", replace: true }],
    });
    await vi.waitFor(() => expect(outcomes(frame)).toHaveLength(1));
    expect(outcomes(frame)[0]).toMatchObject({
      type: "snapshotError",
      actionIndex: 0,
      reason: "Cannot record a secret field",
    });
    expect(await probed(frame)).toBe("");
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

  it("fails outside any action when the snapshot engine did not load", async () => {
    const frame = mount(
      '<input type="checkbox" data-vid="aaaaaaaa">',
      {
        seed: "snap0004",
        deterministic: false,
        actions: [{ t: "check", target: { vid: "aaaaaaaa" }, checked: true }],
      },
      false,
    );
    await vi.waitFor(() => expect(outcomes(frame)).toHaveLength(1));
    expect(outcomes(frame)[0]).toMatchObject({
      type: "snapshotError",
      actionIndex: null,
      reason: "The snapshot engine did not load",
    });
  });

  it("records after the replay and sends the final scroll when recording stops", async () => {
    const frame = mount(
      '<div style="height: 3000px"></div>' +
        '<script>addEventListener("message", (event) => { if (event.data === "scroll") scrollTo(0, 400); });</script>',
      { seed: "snap0005", deterministic: false, actions: [], record: true },
    );
    await vi.waitFor(() =>
      expect(frame.messages.filter((m) => m.type === "recording")).toHaveLength(1),
    );
    expect(frame.messages.find((m) => m.type === "recording")).toMatchObject({
      recording: true,
      count: 0,
    });
    // The ready outcome comes before the recording starts.
    expect(frame.messages.findIndex((m) => m.type === "snapshotReady")).toBeLessThan(
      frame.messages.findIndex((m) => m.type === "recording"),
    );
    // Scrolled by the page itself: the browser still reports a trusted scroll.
    document.querySelector("iframe")?.contentWindow?.postMessage("scroll", "*");
    await new Promise((resolve) => setTimeout(resolve, 100));
    frame.send({ type: "stopRecording" });
    await vi.waitFor(() =>
      expect(frame.messages.filter((m) => m.type === "recording")).toHaveLength(2),
    );
    expect(frame.messages.filter((m) => m.type === "recordedAction")).toEqual([
      expect.objectContaining({ index: 0, action: { t: "scroll", x: 0, y: 400 } }),
    ]);
    expect(frame.messages.filter((m) => m.type === "recording").at(-1)).toMatchObject({
      recording: false,
      count: 1,
      truncated: false,
    });
  });

  it("records an independently scrolling body as its own target", async () => {
    const frame = mount(
      "<style>html { height: 100%; overflow: hidden } body { height: 100%; overflow: auto; margin: 0 }</style>" +
        '<div style="height: 3000px"></div>' +
        '<script>addEventListener("message", (event) => { if (event.data === "scroll") document.body.scrollTop = 300; });</script>',
      { seed: "snap0006", deterministic: false, actions: [], record: true },
    );
    await vi.waitFor(() => expect(frame.messages.some((m) => m.type === "recording")).toBe(true));
    document.querySelector("iframe")?.contentWindow?.postMessage("scroll", "*");
    await new Promise((resolve) => setTimeout(resolve, 100));
    frame.send({ type: "stopRecording" });
    await vi.waitFor(() =>
      expect(frame.messages.filter((m) => m.type === "recording")).toHaveLength(2),
    );
    expect(frame.messages.filter((m) => m.type === "recordedAction")).toEqual([
      expect.objectContaining({
        action: { t: "scroll", target: { fallback: { css: "body:nth-of-type(1)" } }, x: 0, y: 300 },
      }),
    ]);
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
      started = startSnapshot(win, (body) => posted.push(body), engine).replayed;
    }).not.toThrow();
    await started;
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ type: "snapshotError", actionIndex: null, repairs: [] });
  });
});

it.each([false, true])(
  "waits for load and replay before flow:ready (snapshot %s)",
  async (replay) => {
    // Deliver configuration synchronously during parsing so even a fast load cannot win the race.
    const send = (body: HostMessageBody) =>
      `dispatchEvent(new MessageEvent("message", { source: parent, origin: ${JSON.stringify(location.origin)}, data: ${JSON.stringify(hostMessage(FRAME_ID, body))} }));`;
    const frame = mount(
      `<button data-vid="button01">Go</button>
    <script>
      ${send({ type: "init" })}
      ${send({ type: "setPrototype", flows: [] })}
      addEventListener("load", () => { ${send({ type: "ping", seq: 1 })} }, { capture: true });
    </script>`,
      replay
        ? {
            seed: "snap0001",
            deterministic: false,
            actions: [{ t: "click", target: { vid: "button01" } }],
          }
        : undefined,
    );
    await vi.waitFor(() => expect(frame.messages.some((m) => m.type === "flow:ready")).toBe(true));
    await vi.waitFor(() => expect(frame.messages.some((m) => m.type === "pong")).toBe(true));
    const types = frame.messages.map((m) => m.type);
    // flow:ready is posted once, and only after the snapshot replay has finished.
    expect(types.filter((type) => type === "flow:ready")).toHaveLength(1);
    if (replay) expect(types.indexOf("snapshotReady")).toBeLessThan(types.indexOf("flow:ready"));
    else expect(types).not.toContain("snapshotReady");
  },
);
