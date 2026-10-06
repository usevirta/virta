/**
 * The built runtime bundle inside a sandboxed srcdoc frame (opaque origin), loaded in `<head>`
 * before page content as in production (M1-18).
 */
import { afterEach, describe, expect, inject, it, vi } from "vitest";
import { hostMessage, postToFrame, readFrameMessage } from "./protocol";
import type { FrameMessage } from "./protocol";

const bundle = inject("runtimeBundle").replace(/<\/(script)/gi, "<\\/$1");

interface Harness {
  iframe: HTMLIFrameElement;
  /** Protocol messages accepted from the frame. */
  messages: FrameMessage[];
  /** Raw data posted by page scripts for the test. */
  pageData: unknown[];
  send(frameId: string, body: Parameters<typeof hostMessage>[1]): void;
  load(body: string): void;
}

const cleanups: (() => void)[] = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup();
  }
});

function frameDocument(body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><script>${bundle}</script></head><body>${body}</body></html>`;
}

/** Mounts a frame; with `autoInit` the host answers every `ready` with `init(frameId)`. */
function mountFrame(body: string, options: { frameId?: string; autoInit?: boolean } = {}): Harness {
  const frameId = options.frameId ?? "frame-1";
  const iframe = document.createElement("iframe");
  iframe.setAttribute("sandbox", "allow-scripts allow-forms");
  iframe.name = "target";
  const harness: Harness = {
    iframe,
    messages: [],
    pageData: [],
    send(id, message) {
      postToFrame(iframe.contentWindow!, hostMessage(id, message));
    },
    load(html) {
      iframe.srcdoc = frameDocument(html);
    },
  };
  const onMessage = (event: MessageEvent) => {
    if (event.source !== iframe.contentWindow) {
      return;
    }
    const message = readFrameMessage(event, { source: iframe.contentWindow, frameId });
    if (!message) {
      harness.pageData.push(event.data);
      return;
    }
    harness.messages.push(message);
    if (message.type === "ready" && options.autoInit !== false) {
      harness.send(frameId, { type: "init" });
    }
  };
  window.addEventListener("message", onMessage);
  harness.load(body);
  document.body.append(iframe);
  cleanups.push(() => {
    window.removeEventListener("message", onMessage);
    iframe.remove();
  });
  return harness;
}

const ofType = <T extends FrameMessage["type"]>(messages: FrameMessage[], type: T) =>
  messages.filter((m): m is Extract<FrameMessage, { type: T }> => m.type === type);

describe("runtime in a sandboxed frame", () => {
  it("runs in an opaque origin where native storage is unavailable", async () => {
    const h = mountFrame(`<script>parent.postMessage({ origin: location.origin }, "*")</script>`);
    await vi.waitFor(() => expect(h.pageData).toEqual([{ origin: "null" }]));
  });

  it("reports a thrown error with message and stack", async () => {
    const h = mountFrame(
      `<script>function explode() { throw new Error("boom"); } explode();</script>`,
    );
    await vi.waitFor(() => expect(ofType(h.messages, "error")).toHaveLength(1));
    const [error] = ofType(h.messages, "error");
    expect(error).toMatchObject({ frameId: "frame-1", kind: "error", source: "about:srcdoc" });
    expect(error?.message).toContain("boom");
    expect(error?.stack).toContain("Error: boom");
    expect(error?.stack).toContain("explode");
    expect(error?.line).toBeGreaterThan(0);
  });

  it("queues errors raised before init and delivers them after", async () => {
    const h = mountFrame(`<script>Promise.reject(new TypeError("early"));</script>`, {
      autoInit: false,
    });
    await vi.waitFor(() => expect(ofType(h.messages, "ready")).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ofType(h.messages, "error")).toEqual([]);

    h.send("frame-1", { type: "init" });
    await vi.waitFor(() =>
      expect(ofType(h.messages, "error")).toEqual([
        expect.objectContaining({
          kind: "unhandledrejection",
          message: "Uncaught (in promise) TypeError: early",
        }),
      ]),
    );
  });

  it("provides per-frame in-memory storage that resets on reload", async () => {
    const page = `<script>
      const before = localStorage.getItem("visits");
      localStorage.setItem("visits", 1);
      sessionStorage.session = "s";
      parent.postMessage({
        before,
        visits: localStorage.getItem("visits"),
        length: localStorage.length,
        key: localStorage.key(0),
        session: sessionStorage.getItem("session"),
        separate: localStorage.getItem("session"),
        isStorage: localStorage instanceof Storage && sessionStorage instanceof Storage,
      }, "*");
    </script>`;
    const expected = {
      before: null,
      visits: "1",
      length: 1,
      key: "visits",
      session: "s",
      separate: null,
      isStorage: true,
    };
    const h = mountFrame(page);
    const other = mountFrame(page, { frameId: "frame-2" });
    await vi.waitFor(() => expect(h.pageData).toEqual([expected]));
    await vi.waitFor(() => expect(other.pageData).toEqual([expected]));

    h.load(page);
    await vi.waitFor(() => expect(h.pageData).toEqual([expected, expected]));
  });

  it("ignores messages from unexpected sources and other frame ids", async () => {
    // The page forges an init to itself before the host sends the real one.
    const h = mountFrame(
      `<script>
        postMessage({ channel: "virta", v: 1, type: "init", frameId: "forged" }, "*");
        setTimeout(() => parent.postMessage("forged-sent", "*"), 50);
      </script>`,
      { autoInit: false },
    );
    await vi.waitFor(() => expect(h.pageData).toContain("forged-sent"));
    h.send("frame-1", { type: "init" });
    h.send("forged", { type: "ping", seq: 1 });
    h.send("frame-1", { type: "ping", seq: 2 });
    await vi.waitFor(() => expect(ofType(h.messages, "pong")).toHaveLength(1));
    expect(ofType(h.messages, "pong")[0]).toMatchObject({ frameId: "frame-1", seq: 2 });

    // A sibling frame addressing the runtime directly is ignored too.
    const sibling = document.createElement("iframe");
    sibling.setAttribute("sandbox", "allow-scripts");
    sibling.srcdoc = `<script>
      parent.frames["target"].postMessage({ channel: "virta", v: 1, type: "ping", frameId: "frame-1", seq: 3 }, "*");
    </script>`;
    document.body.append(sibling);
    cleanups.push(() => sibling.remove());
    await new Promise((resolve) => setTimeout(resolve, 100));
    h.send("frame-1", { type: "ping", seq: 4 });
    await vi.waitFor(() => expect(ofType(h.messages, "pong")).toHaveLength(2));
    expect(ofType(h.messages, "pong").map((m) => m.seq)).toEqual([2, 4]);
  });

  it("hides protocol messages from page scripts", async () => {
    const h = mountFrame(
      `<script>addEventListener("message", (e) => parent.postMessage({ seen: e.data }, "*"));</script>`,
    );
    await vi.waitFor(() => expect(ofType(h.messages, "ready")).toHaveLength(1));
    h.send("frame-1", { type: "ping", seq: 1 });
    await vi.waitFor(() => expect(ofType(h.messages, "pong")).toHaveLength(1));
    expect(h.pageData).toEqual([]);
  });
});
