import { PROTOCOL_CHANNEL, PROTOCOL_VERSION, type HostMessage } from "@virta/runtime/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createFrameHost,
  FRAME_REFERRER_POLICY,
  FRAME_SANDBOX,
  MAX_AUTO_HEIGHT,
  MAX_FRAME_ERRORS,
  RELOAD_DEBOUNCE_MS,
  type FrameDocumentInput,
} from "./FrameHost";

type Listener = (event: MessageEvent) => void;

/** A stand-in iframe: records `srcdoc` loads and what the host posts to its window. */
function fakeFrame() {
  const posted: HostMessage[] = [];
  const contentWindow = {
    postMessage: (message: HostMessage) => {
      posted.push(message);
    },
  };
  const attributes = new Map<string, string>();
  const loads: string[] = [];
  const iframe = {
    contentWindow,
    setAttribute: (name: string, value: string) => attributes.set(name, value),
    getAttribute: (name: string) => attributes.get(name) ?? null,
    set srcdoc(value: string) {
      loads.push(value);
    },
  };
  let listener: Listener | null = null;
  const messages = {
    addEventListener: (_type: string, fn: Listener) => {
      listener = fn;
    },
    removeEventListener: () => {
      listener = null;
    },
  };
  /** Delivers a message as if the frame window posted it. */
  const fromFrame = (data: Record<string, unknown>, source: unknown = contentWindow) => {
    listener?.({
      data: { channel: PROTOCOL_CHANNEL, v: PROTOCOL_VERSION, ...data },
      source,
    } as MessageEvent);
  };
  return {
    iframe: iframe as unknown as HTMLIFrameElement,
    attributes,
    loads,
    posted,
    messages,
    fromFrame,
    hasListener: () => listener !== null,
  };
}

const source = (patch: Partial<FrameDocumentInput["source"]> = {}): FrameDocumentInput => ({
  source: { html: "<main></main>", css: "", js: "", managedCss: "", ...patch },
});

function setup() {
  const frame = fakeFrame();
  let ids = 0;
  const queue: { callback: (() => void) | null } = { callback: null };
  const frames = { requested: 0 };
  const host = createFrameHost({
    iframe: frame.iframe,
    compose: (input) => JSON.stringify(input.source),
    messages: frame.messages,
    createFrameId: () => `id-${++ids}`,
    requestFrame: (callback) => {
      frames.requested += 1;
      queue.callback = callback;
      return () => {
        if (queue.callback === callback) queue.callback = null;
      };
    },
  });
  /** Runs the animation frame callback, if one is waiting. */
  const nextFrame = () => {
    const callback = queue.callback;
    queue.callback = null;
    callback?.();
  };
  return { frame, host, nextFrame, frames };
}

describe("FrameHost", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sandboxes the iframe without allow-same-origin", () => {
    const { frame } = setup();
    const sandbox = frame.attributes.get("sandbox") ?? "";
    expect(sandbox).toBe(FRAME_SANDBOX);
    expect(sandbox.split(/\s+/)).not.toContain("allow-same-origin");
    expect(FRAME_SANDBOX.split(/\s+/)).toEqual(["allow-scripts", "allow-forms"]);
  });

  it("sets no-referrer on the iframe", () => {
    const { frame } = setup();
    expect(frame.attributes.get("referrerpolicy")).toBe("no-referrer");
    expect(FRAME_REFERRER_POLICY).toBe("no-referrer");
  });

  it("loads the first input right away", () => {
    const { frame, host } = setup();
    host.update(source());
    expect(frame.loads).toHaveLength(1);
  });

  it("reloads once, 300 ms after the last html edit", () => {
    const { frame, host } = setup();
    host.update(source());
    host.update(source({ html: "<main>a</main>" }));
    vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS - 1);
    host.update(source({ html: "<main>ab</main>" }));
    vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS - 1);
    expect(frame.loads).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(frame.loads).toHaveLength(2);
    expect(frame.loads[1]).toContain("<main>ab</main>");
    vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS * 10);
    expect(frame.loads).toHaveLength(2);
  });

  it("reloads after js edits too", () => {
    const { frame, host } = setup();
    host.update(source());
    host.update(source({ js: "console.log(1)" }));
    vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS);
    expect(frame.loads).toHaveLength(2);
  });

  it("never reloads for css or managedCss edits and swaps the sheets instead", () => {
    const { frame, host } = setup();
    host.update(source());
    frame.fromFrame({ type: "ready", frameId: null });
    host.update(source({ css: "main { color: red }" }));
    host.update(source({ css: "main { color: red }", managedCss: ".x { margin: 0 }" }));
    vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS * 10);
    expect(frame.loads).toHaveLength(1);
    expect(frame.posted.filter((message) => message.type === "replaceSheet")).toEqual([
      expect.objectContaining({ frameId: "id-1", id: "page", css: "main { color: red }" }),
      expect.objectContaining({ frameId: "id-1", id: "managed", css: ".x { margin: 0 }" }),
    ]);
  });

  it("cancels a pending reload when the html goes back to the loaded text", () => {
    const { frame, host } = setup();
    host.update(source());
    host.update(source({ html: "<main>x</main>" }));
    host.update(source());
    vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS);
    expect(frame.loads).toHaveLength(1);
  });

  it("answers every ready with a fresh frame id and drops messages for older ids", () => {
    const { frame, host, nextFrame } = setup();
    host.update(source());
    frame.fromFrame({ type: "ready", frameId: null });
    expect(frame.posted).toEqual([expect.objectContaining({ type: "init", frameId: "id-1" })]);
    frame.fromFrame({ type: "size", frameId: "id-1", width: 400, height: 500 });
    nextFrame();
    expect(host.getState().height).toBe(500);

    host.update(source({ html: "<p>new</p>" }));
    vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS);
    // Late message of the replaced document.
    frame.fromFrame({ type: "size", frameId: "id-1", width: 400, height: 900 });
    nextFrame();
    expect(host.getState().height).toBe(500);
    frame.fromFrame({ type: "ready", frameId: null });
    expect(frame.posted.at(-1)).toEqual(expect.objectContaining({ type: "init", frameId: "id-2" }));
    frame.fromFrame({ type: "size", frameId: "id-2", width: 400, height: 700 });
    nextFrame();
    expect(host.getState().height).toBe(700);
  });

  it("ignores messages from other windows and invalid messages", () => {
    const { frame, host } = setup();
    host.update(source());
    frame.fromFrame({ type: "ready", frameId: null }, {});
    expect(frame.posted).toEqual([]);
    frame.fromFrame({ type: "ready", frameId: null });
    frame.fromFrame({ type: "size", frameId: "id-1", width: -1, height: "tall" });
    expect(host.getState().height).toBeNull();
  });

  it("sends sheets edited before the runtime was ready right after init", () => {
    const { frame, host } = setup();
    host.update(source());
    host.update(source({ css: "body { margin: 0 }" }));
    expect(frame.posted).toEqual([]);
    frame.fromFrame({ type: "ready", frameId: null });
    expect(frame.posted.map((message) => message.type)).toEqual(["init", "replaceSheet"]);
  });

  it("caps the measured height", () => {
    const { frame, host, nextFrame } = setup();
    host.update(source());
    frame.fromFrame({ type: "ready", frameId: null });
    frame.fromFrame({ type: "size", frameId: "id-1", width: 400, height: MAX_AUTO_HEIGHT + 5000 });
    nextFrame();
    expect(host.getState()).toMatchObject({ height: MAX_AUTO_HEIGHT, capped: true });
  });

  it("coalesces a flood of size messages into one update per animation frame", () => {
    const { frame, host, nextFrame, frames } = setup();
    const changes = vi.fn();
    host.update(source());
    frame.fromFrame({ type: "ready", frameId: null });
    host.subscribe(changes);
    for (let height = 1; height <= 1000; height += 1) {
      frame.fromFrame({ type: "size", frameId: "id-1", width: 400, height });
    }
    expect(frames.requested).toBe(1);
    expect(changes).not.toHaveBeenCalled();
    nextFrame();
    expect(changes).toHaveBeenCalledTimes(1);
    expect(host.getState().height).toBe(1000);

    frame.fromFrame({ type: "size", frameId: "id-1", width: 400, height: 1200 });
    expect(frames.requested).toBe(2);
    nextFrame();
    expect(host.getState().height).toBe(1200);
  });

  it("drops a pending size when the document reloads", () => {
    const { frame, host, nextFrame } = setup();
    host.update(source());
    frame.fromFrame({ type: "ready", frameId: null });
    frame.fromFrame({ type: "size", frameId: "id-1", width: 400, height: 800 });
    host.update(source({ html: "<p>new</p>" }));
    vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS);
    nextFrame();
    expect(host.getState().height).toBeNull();
  });

  it("collects page errors, bounded, and clears them on reload", () => {
    const { frame, host } = setup();
    const changes = vi.fn();
    host.subscribe(changes);
    host.update(source());
    frame.fromFrame({ type: "ready", frameId: null });
    frame.fromFrame({ type: "error", frameId: "id-1", kind: "error", message: "boom", line: 3 });
    expect(host.getState().errors).toEqual([{ kind: "error", message: "boom", line: 3 }]);
    expect(changes).toHaveBeenCalled();
    for (let i = 0; i < MAX_FRAME_ERRORS + 2; i++) {
      frame.fromFrame({ type: "error", frameId: "id-1", kind: "console", message: `e${i}` });
    }
    frame.fromFrame({ type: "errorsSuppressed", frameId: "id-1", count: 7 });
    expect(host.getState().errors).toHaveLength(MAX_FRAME_ERRORS);
    expect(host.getState().suppressed).toBe(3 + 7);

    host.update(source({ html: "<p>fixed</p>" }));
    vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS);
    expect(host.getState()).toMatchObject({ errors: [], suppressed: 0 });
  });

  it("stops listening and cancels the pending reload on dispose", () => {
    const { frame, host } = setup();
    host.update(source());
    host.update(source({ html: "<p>later</p>" }));
    host.dispose();
    vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS);
    expect(frame.loads).toHaveLength(1);
    expect(frame.hasListener()).toBe(false);
  });
});
