/**
 * The snapshot engine as production frames load it (M6-08): the document comes from the real
 * composer, with its CSP, and the runtime and engine from a render origin (answered by the
 * browser context), the engine checked against its integrity from an opaque-origin frame.
 */
import { composeFrameDocument } from "@virta/render";
import {
  hostMessage,
  postToFrame,
  readFrameMessage,
  SNAPSHOT_ENGINE_UNAVAILABLE,
  type FrameMessage,
} from "@virta/runtime/protocol";
import { afterEach, describe, expect, inject, it, vi } from "vitest";
import { commands } from "vitest/browser";
import { FRAME_SANDBOX } from "./FrameHost";

declare module "vitest/browser" {
  interface BrowserCommands {
    serveScripts: (host: string, files: Record<string, string | string[]>) => Promise<void>;
  }
}

const RUNTIME_VERSION = "0123456789abcdef";
const ENGINE_VERSION = "fedcba9876543210";
const FRAME_ID = "frame-engine";

async function sha384(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-384", new TextEncoder().encode(text));
  return `sha384-${btoa(String.fromCharCode(...new Uint8Array(digest)))}`;
}

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** Mounts a frame composed for `host`, the engine announced with `integrity`; its messages. */
async function mount(host: string, integrity: string): Promise<FrameMessage[]> {
  const engine = inject("snapshotEngineBundle");
  await commands.serveScripts(host, {
    [`/runtime/${RUNTIME_VERSION}.js`]: inject("runtimeBundle"),
    [`/runtime/snapshot/${ENGINE_VERSION}.js`]: engine,
  });
  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", FRAME_SANDBOX);
  const messages: FrameMessage[] = [];
  const onMessage = (event: MessageEvent) => {
    const message = readFrameMessage(event, { source: iframe.contentWindow, frameId: FRAME_ID });
    if (!message) return;
    messages.push(message);
    if (message.type === "ready") {
      postToFrame(iframe.contentWindow!, hostMessage(FRAME_ID, { type: "init" }));
    }
  };
  window.addEventListener("message", onMessage);
  cleanups.push(() => {
    window.removeEventListener("message", onMessage);
    iframe.remove();
  });
  iframe.srcdoc = composeFrameDocument({
    mode: "editor",
    renderOrigin: `https://${host}`,
    runtimeVersion: RUNTIME_VERSION,
    snapshotEngine: { version: ENGINE_VERSION, integrity },
    snapshot: {
      seed: "snap0001",
      deterministic: true,
      actions: [{ t: "check", target: { vid: "a1b2c3d4" }, checked: true }],
    },
    source: {
      html: '<input type="checkbox" data-vid="a1b2c3d4">',
      css: "",
      js: "",
      managedCss: "",
    },
  });
  document.body.append(iframe);
  return messages;
}

const outcome = (messages: FrameMessage[]) =>
  messages.find((m) => m.type === "snapshotReady" || m.type === "snapshotError");

describe("snapshot engine from the render origin", () => {
  it("loads an engine whose integrity matches and replays the snapshot", async () => {
    const messages = await mount(
      "render-a.virta.test",
      await sha384(inject("snapshotEngineBundle")),
    );
    await vi.waitFor(() => expect(outcome(messages)).toBeDefined(), { timeout: 5000 });
    expect(outcome(messages)).toMatchObject({ type: "snapshotReady", repairs: [] });
  });

  it("refuses an engine whose integrity does not match, and reports the snapshot failed", async () => {
    const messages = await mount("render-b.virta.test", await sha384("another build"));
    await vi.waitFor(() => expect(outcome(messages)).toBeDefined(), { timeout: 5000 });
    expect(outcome(messages)).toMatchObject({
      type: "snapshotError",
      actionIndex: null,
      reason: SNAPSHOT_ENGINE_UNAVAILABLE,
    });
    // The runtime still runs: it measured the page.
    await vi.waitFor(() => expect(messages.some((m) => m.type === "size")).toBe(true));
  });
});
