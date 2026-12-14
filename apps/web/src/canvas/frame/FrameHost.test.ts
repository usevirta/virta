import {
  SHELL_CHANNEL,
  SHELL_DOCUMENT,
  SHELL_READY,
  type ShellDocument,
} from "@virta/render/frame-shell";
import { SNAPSHOT_ATTRIBUTE as COMPOSED_SNAPSHOT_ATTRIBUTE } from "@virta/render/parts";
import {
  MAX_RECORDED_ACTIONS,
  MAX_RECORDED_TEXT_LENGTH,
  MAX_RECORDING_BYTES,
  PROTOCOL_CHANNEL,
  PROTOCOL_VERSION,
  SNAPSHOT_ATTRIBUTE,
  type HostMessage,
} from "@virta/runtime/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createFrameHost,
  FRAME_REFERRER_POLICY,
  FRAME_SANDBOX,
  MAX_AUTO_HEIGHT,
  MAX_FRAME_ERRORS,
  CAPTURE_MIN_INTERVAL_MS,
  HANDSHAKE_MIN_INTERVAL_MS,
  NAVIGATION_CHECK_MS,
  INSPECT_THROTTLE_MS,
  INSPECT_TIMEOUT_MS,
  RELOAD_DEBOUNCE_MS,
  type FrameDocumentInput,
  type FrameHostOptions,
} from "./FrameHost";
import { pngHeader } from "./thumbnail-test-utils";

type Listener = (event: MessageEvent) => void;

/** A stand-in iframe: records document loads and what the host posts to its window. */
function fakeFrame() {
  const posted: HostMessage[] = [];
  const documents: ShellDocument[] = [];
  const contentWindow = {
    postMessage: (message: HostMessage | ShellDocument) => {
      if (message.type === SHELL_DOCUMENT) documents.push(message);
      else posted.push(message);
    },
  };
  const attributes = new Map<string, string>();
  const loads: string[] = [];
  const urls: string[] = [];
  let onLoad: (() => void) | null = null;
  const iframe = {
    contentWindow,
    addEventListener: (_type: string, fn: () => void) => {
      onLoad = fn;
    },
    removeEventListener: () => {
      onLoad = null;
    },
    setAttribute: (name: string, value: string) => attributes.set(name, value),
    removeAttribute: (name: string) => attributes.delete(name),
    getAttribute: (name: string) => attributes.get(name) ?? null,
    set src(value: string) {
      urls.push(value);
    },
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
    urls,
    documents,
    posted,
    messages,
    fromFrame,
    /** The iframe finished loading a document (ours or one the page navigated to). */
    fireLoad: () => onLoad?.(),
    hasListener: () => listener !== null,
    hasLoadListener: () => onLoad !== null,
  };
}

const source = (patch: Partial<FrameDocumentInput["source"]> = {}): FrameDocumentInput => ({
  source: { html: "<main></main>", css: "", js: "", managedCss: "", ...patch },
});

/** A capture target: a name for the test, and the document it must show. */
type Target = { name: string; documentId: string };
const targets = new Map<string, Target>();
/** The same object for the same name and document, as a memoized target would be. */
const target = (name: string, documentId = ""): Target => {
  const key = `${name}@${documentId}`;
  let value = targets.get(key);
  if (!value) {
    value = { name, documentId };
    targets.set(key, value);
  }
  return value;
};

function setup(
  options: Pick<
    FrameHostOptions<Target>,
    "onThumbnail" | "onElementSelected" | "onEscape" | "onPrototypeEvent" | "shellUrl"
  > = {},
) {
  const frame = fakeFrame();
  let ids = 0;
  const queue: { callback: (() => void) | null } = { callback: null };
  const frames = { requested: 0 };
  const host = createFrameHost<Target>({
    iframe: frame.iframe,
    compose: (input) => JSON.stringify(input.source),
    messages: frame.messages,
    ...options,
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

  it("collects bounded smart visuals only from the requested document and sequence", async () => {
    const { host, frame } = setup();
    host.update(source());
    host.setPrototype([]);
    frame.fromFrame({ type: "ready", frameId: null });
    const pending = host.collectSmart();
    expect(frame.posted.at(-1)).toMatchObject({ type: "flow:collect", seq: 1 });
    const element = {
      vid: "button01",
      x: 0,
      y: 0,
      width: 20,
      height: 30,
      opacity: 1,
      css: "",
      text: "Next",
    };
    const answer = { type: "flow:elements", frameId: "id-1", seq: 1, elements: [element] };
    frame.fromFrame({ ...answer, seq: 2, elements: [] });
    frame.fromFrame({ ...answer, frameId: "old", elements: [] });
    frame.fromFrame({ ...answer, elements: [{ ...element, width: 0 }] });
    frame.fromFrame(answer);
    await expect(pending).resolves.toEqual([element]);
    const abandoned = host.collectSmart();
    host.dispose();
    await expect(abandoned).resolves.toEqual([]);
  });

  it("accepts only configured flow ids on the current prototype channel", () => {
    const callback = vi.fn();
    const { host, frame } = setup({ onPrototypeEvent: callback });
    host.update(source());
    const flows = [{ flowId: "flow00000001", vid: "button01", trigger: "click" }] as const;
    host.setPrototype([...flows]);
    frame.fromFrame({ type: "ready", frameId: null });
    expect(frame.posted.at(-1)).toMatchObject({ type: "setPrototype", flows });
    const message = { type: "flow:trigger", frameId: "id-1", flowId: "flow00000001" };
    frame.fromFrame({ ...message, frameId: "stale" });
    frame.fromFrame({ ...message, flowId: "flow00000002" });
    frame.fromFrame({ ...message, url: "https://example.com" });
    frame.fromFrame({ ...message, type: "flow:end" });
    expect(callback).not.toHaveBeenCalled();
    frame.fromFrame(message);
    expect(callback).toHaveBeenCalledTimes(1);
    host.setPrototype(null);
    frame.fromFrame(message);
    expect(callback).toHaveBeenCalledTimes(1);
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

  it("reloads when the embedded frame permission changes, treating absent as off", () => {
    const { frame, host } = setup();
    host.update(source());
    host.update({ ...source(), allowFrames: false });
    vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS);
    expect(frame.loads).toHaveLength(1);
    host.update({ ...source(), allowFrames: true });
    vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS);
    expect(frame.loads).toHaveLength(2);
    expect(frame.urls).toEqual([]);
    frame.fromFrame({ channel: SHELL_CHANNEL, type: SHELL_READY });
    expect(frame.documents).toEqual([]);
  });

  describe("frame shell", () => {
    const shellUrl = "https://render.example/frame-shell";
    const ready = { channel: SHELL_CHANNEL, type: SHELL_READY };
    const input = { ...source(), allowFrames: true };

    it("supplies the pending document once, only to the frame's own shell", () => {
      const { frame, host } = setup({ shellUrl });
      frame.fromFrame(ready);
      frame.attributes.set("srcdoc", "old");
      host.update(input);
      expect(frame.attributes.has("srcdoc")).toBe(false);
      expect(frame.loads).toEqual([]);
      expect(frame.urls).toEqual([shellUrl]);
      frame.fireLoad();
      frame.fireLoad();
      vi.advanceTimersByTime(NAVIGATION_CHECK_MS);
      expect(host.getState().navigated).toBe(false);
      frame.fromFrame(ready, {});
      frame.fromFrame({ type: SHELL_READY });
      frame.fromFrame({ type: "ready", frameId: null });
      expect(frame.documents).toEqual([]);
      expect(frame.posted).toEqual([]);

      frame.fromFrame(ready);
      frame.fromFrame(ready);
      expect(frame.documents).toEqual([
        { channel: SHELL_CHANNEL, type: SHELL_DOCUMENT, html: JSON.stringify(input.source) },
      ]);
      frame.fromFrame({ type: "ready", frameId: null });
      expect(frame.posted).toEqual([expect.objectContaining({ type: "init" })]);
    });

    it("counts loads after the write and restores through a fresh shell", () => {
      const { frame, host } = setup({ shellUrl });
      host.update(input);
      frame.fireLoad();
      frame.fromFrame(ready);
      frame.fireLoad();
      vi.advanceTimersByTime(NAVIGATION_CHECK_MS);
      expect(host.getState().navigated).toBe(false);
      frame.fireLoad();
      frame.fromFrame(ready);
      expect(frame.documents).toHaveLength(1);
      vi.advanceTimersByTime(NAVIGATION_CHECK_MS);
      expect(host.getState().navigated).toBe(true);
      expect(frame.urls).toEqual([shellUrl, shellUrl]);
      frame.fireLoad();
      frame.fromFrame(ready);
      expect(frame.documents).toHaveLength(2);
      expect(frame.documents[1]).toEqual(frame.documents[0]);
    });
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

  it("swaps the token sheet and sets the token attributes of <html> without reloading", () => {
    const { frame, host } = setup();
    host.update({ ...source(), tokensCss: ":root { --c: red; }" });
    frame.fromFrame({ type: "ready", frameId: null });
    host.update({ ...source(), tokensCss: ":root { --c: blue; }" });
    host.update({
      ...source(),
      tokensCss: ":root { --c: blue; }",
      htmlAttributes: { "data-mode-theme": "dark" },
    });
    // Unchanged attributes: nothing to send.
    host.update({
      ...source(),
      tokensCss: ":root { --c: blue; }",
      htmlAttributes: { "data-mode-theme": "dark" },
    });
    vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS * 10);
    expect(frame.loads).toHaveLength(1);
    expect(
      frame.posted.filter(
        (message) => message.type === "replaceSheet" || message.type === "setHtmlAttributes",
      ),
    ).toEqual([
      expect.objectContaining({ id: "tokens", css: ":root { --c: blue; }" }),
      expect.objectContaining({
        type: "setHtmlAttributes",
        attributes: { "data-mode-theme": "dark" },
      }),
    ]);
  });

  it("sets token attributes changed while the document was loading once it is ready", () => {
    const { frame, host } = setup();
    host.update(source());
    host.update({ ...source(), htmlAttributes: { "data-mode-theme": "dark" } });
    frame.fromFrame({ type: "ready", frameId: null });
    expect(frame.loads).toHaveLength(1);
    expect(frame.posted.filter((message) => message.type === "setHtmlAttributes")).toEqual([
      expect.objectContaining({ attributes: { "data-mode-theme": "dark" } }),
    ]);
  });

  it("swaps sheets with resolved asset URLs and reloads when the resolutions change", () => {
    const { frame, host } = setup();
    const resolveAsset = ({ kind }: { kind: string }) =>
      kind === "alias" ? "https://r.test/a/1?sig=s" : undefined;
    const managedCss = '#hero { background-image: url("asset://@hero"); }';
    host.update({ ...source(), resolveAsset, assets: "@hero=https://r.test/a/1?sig=s" });
    frame.fromFrame({ type: "ready", frameId: null });
    host.update({
      ...source({ managedCss }),
      resolveAsset,
      assets: "@hero=https://r.test/a/1?sig=s",
    });
    vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS * 10);
    expect(frame.loads).toHaveLength(1);
    expect(frame.posted.filter((message) => message.type === "replaceSheet")).toEqual([
      expect.objectContaining({
        id: "managed",
        css: '#hero { background-image: url("https://r.test/a/1?sig=s"); }',
      }),
    ]);

    host.update({ ...source({ managedCss }), resolveAsset, assets: "@hero=https://r.test/a/2" });
    vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS);
    expect(frame.loads).toHaveLength(2);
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
    expect(frame.hasLoadListener()).toBe(false);
  });

  describe("snapshots", () => {
    const checked = {
      seed: "snap0001",
      deterministic: false,
      actions: [{ t: "check" as const, target: { vid: "a1b2c3d4" }, checked: true }],
    };
    const withSnapshot = (
      snapshot: FrameDocumentInput["snapshot"],
      patch: Partial<FrameDocumentInput["source"]> = {},
    ): FrameDocumentInput => ({ ...source(patch), snapshot });
    const repairs = [{ actionIndex: 0, proposedVid: "b1b2c3d4" }];

    it("composes the snapshot where the runtime reads it", () => {
      expect(COMPOSED_SNAPSHOT_ATTRIBUTE).toBe(SNAPSHOT_ATTRIBUTE);
    });

    it("reloads when the snapshot changes, never when it stays the same", () => {
      const { frame, host } = setup();
      host.update(withSnapshot(checked));
      host.update(withSnapshot({ ...checked }));
      vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS);
      expect(frame.loads).toHaveLength(1);
      host.update(withSnapshot({ ...checked, actions: [] }));
      vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS);
      expect(frame.loads).toHaveLength(2);
      host.update(source());
      vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS);
      expect(frame.loads).toHaveLength(3);
    });

    it("keeps the replay outcome with the snapshot it belongs to", () => {
      const { frame, host } = setup();
      host.update(withSnapshot(checked));
      frame.fromFrame({ type: "ready", frameId: null });
      expect(host.getState().snapshot ?? null).toBeNull();
      frame.fromFrame({
        type: "snapshotReady",
        frameId: "id-1",
        size: { width: 400, height: 300 },
        repairs,
      });
      expect(host.getState().snapshot).toEqual({ snapshot: checked, repairs });

      frame.fromFrame({
        type: "snapshotError",
        frameId: "id-1",
        actionIndex: 0,
        reason: "target not found: a1b2c3d4",
        repairs: [],
      });
      expect(host.getState().snapshot).toEqual({
        snapshot: checked,
        repairs: [],
        failure: { actionIndex: 0, reason: "target not found: a1b2c3d4" },
      });
    });

    it("clears the outcome on reload and on every ready, the replay running again", () => {
      const { frame, host } = setup();
      const report = (frameId: string) => {
        frame.fromFrame({ type: "snapshotReady", frameId, size: { width: 1, height: 1 }, repairs });
      };
      host.update(withSnapshot(checked));
      frame.fromFrame({ type: "ready", frameId: null });
      report("id-1");
      expect(host.getState().snapshot).not.toBeNull();

      // The page reloaded itself: its runtime replays again.
      frame.fromFrame({ type: "ready", frameId: null });
      expect(host.getState().snapshot).toBeNull();
      report("id-1");
      expect(host.getState().snapshot).toBeNull();
      report("id-2");
      expect(host.getState().snapshot).not.toBeNull();

      host.update(withSnapshot(checked, { html: "<main>edited</main>" }));
      vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS);
      expect(host.getState().snapshot).toBeNull();
    });

    it("ignores outcomes of a document loaded without a snapshot", () => {
      const { frame, host } = setup();
      host.update(source());
      frame.fromFrame({ type: "ready", frameId: null });
      frame.fromFrame({
        type: "snapshotError",
        frameId: "id-1",
        actionIndex: null,
        reason: "forged",
        repairs: [],
      });
      expect(host.getState().snapshot ?? null).toBeNull();
    });

    const typed = (text: string) => ({
      t: "type",
      target: { vid: "a1b2c3d4" },
      text,
      replace: true,
    });
    const recording = (frameId: string, active: boolean, count = 0, truncated = false) => ({
      type: "recording" as const,
      frameId,
      recording: active,
      count,
      truncated,
    });
    /** A host showing a document that records, whose recording started. */
    const startRecording = () => {
      const context = setup();
      const { frame, host } = context;
      host.update(withSnapshot({ ...checked, record: true }));
      frame.fromFrame({ type: "ready", frameId: null });
      frame.fromFrame(recording("id-1", true));
      const recorded = (index: number, action: unknown) => {
        frame.fromFrame({ type: "recordedAction", frameId: "id-1", index, action });
      };
      return { ...context, recorded };
    };

    it("keeps the recorded actions, valid ones only, and stops the recording", () => {
      const { frame, host, nextFrame } = setup();
      const recorded = (index: number, action: unknown) => {
        frame.fromFrame({ type: "recordedAction", frameId: "id-1", index, action });
      };
      host.update(withSnapshot({ ...checked, record: true }));
      frame.fromFrame({ type: "ready", frameId: null });
      // Nothing is recorded before the runtime says the recording started.
      recorded(0, typed("x"));
      host.stopRecording();
      nextFrame();
      expect(host.getState().recording ?? null).toBeNull();
      expect(frame.posted.some((message) => message.type === "stopRecording")).toBe(false);

      frame.fromFrame(recording("id-1", true));
      expect(host.getState().recording).toEqual({ active: true, truncated: false, actions: [] });
      recorded(0, typed("h"));
      recorded(0, typed("hello"));
      recorded(1, { t: "check", target: { vid: "a1b2c3d4" }, checked: "yes" });
      recorded(1, { t: "eval", code: "alert(1)" });
      recorded(1, { t: "swipe", target: { vid: "a1b2c3d4" } });
      recorded(3, { t: "scroll", x: 0, y: 10 });
      recorded(1, { t: "scroll", x: 0, y: 10 });
      // Published on the next animation frame, once.
      expect(host.getState().recording?.actions).toEqual([]);
      nextFrame();
      expect(host.getState().recording).toEqual({
        active: true,
        truncated: false,
        actions: [typed("hello"), { t: "scroll", x: 0, y: 10 }],
      });

      host.stopRecording();
      expect(frame.posted.at(-1)).toEqual(
        expect.objectContaining({ type: "stopRecording", frameId: "id-1" }),
      );
      frame.fromFrame(recording("id-1", false, 2));
      recorded(2, typed("late"));
      nextFrame();
      expect(host.getState().recording).toEqual({
        active: false,
        truncated: false,
        actions: [typed("hello"), { t: "scroll", x: 0, y: 10 }],
      });

      // A new start of the document records anew.
      frame.fromFrame({ type: "ready", frameId: null });
      expect(host.getState().recording).toBeNull();
    });

    it("bounds what a hostile frame floods it with, publishing once per frame", () => {
      const { host, recorded, nextFrame } = startRecording();
      let published = 0;
      host.subscribe(() => {
        published++;
      });
      const huge = "x".repeat(MAX_RECORDED_TEXT_LENGTH + 1);
      for (let index = 0; index < 2000; index++) {
        recorded(Math.min(index, MAX_RECORDED_ACTIONS - 1), typed(huge));
        recorded(0, { ...typed("a"), extra: huge });
        recorded(index % 50, typed("y".repeat(MAX_RECORDED_TEXT_LENGTH)));
      }
      expect(published).toBe(0);
      nextFrame();
      expect(published).toBe(1);
      const state = host.getState().recording!;
      expect(state.truncated).toBe(true);
      expect(state.actions.length).toBeLessThanOrEqual(50);
      expect(JSON.stringify(state.actions).length).toBeLessThanOrEqual(MAX_RECORDING_BYTES);
      // Truncated: nothing more is taken.
      recorded(0, typed("z"));
      nextFrame();
      expect(host.getState().recording?.actions[0]).not.toEqual(typed("z"));
    });

    it("publishes a repeated recording status once", () => {
      const { frame, host, nextFrame } = startRecording();
      let published = 0;
      host.subscribe(() => {
        published++;
      });
      for (let i = 0; i < 1000; i++) frame.fromFrame(recording("id-1", true, i));
      nextFrame();
      expect(published).toBe(0);
      frame.fromFrame(recording("id-1", true, 0, true));
      frame.fromFrame(recording("id-1", true, 0, true));
      expect(published).toBe(1);
      frame.fromFrame(recording("id-1", false));
      frame.fromFrame(recording("id-1", false));
      frame.fromFrame(recording("id-1", true));
      expect(published).toBe(2);
      expect(host.getState().recording).toMatchObject({ active: false, truncated: true });
    });

    it("counts the recording's bytes in UTF-8", () => {
      const { host, recorded, nextFrame } = startRecording();
      // 10 000 CJK characters: 10 000 UTF-16 units, 30 000 bytes of UTF-8. Nine of them fit
      // 256 KiB counted in units, not in bytes.
      for (let index = 0; index < 9; index++) recorded(index, typed("字".repeat(10_000)));
      nextFrame();
      const state = host.getState().recording!;
      expect(state.truncated).toBe(true);
      expect(state.actions).toHaveLength(8);
    });

    it("shows a recording the runtime truncated", () => {
      const { frame, host, recorded } = startRecording();
      recorded(0, typed("a"));
      frame.fromFrame(recording("id-1", true, 1, true));
      expect(host.getState().recording).toEqual({
        active: true,
        truncated: true,
        actions: [typed("a")],
      });
      frame.fromFrame(recording("id-1", false, 1));
      expect(host.getState().recording).toMatchObject({ active: false, truncated: true });
    });

    it("drops the recording as soon as the snapshot is removed, without waiting for ready", () => {
      const { frame, host, recorded, nextFrame } = startRecording();
      recorded(0, typed("a"));
      nextFrame();
      expect(host.getState().recording?.active).toBe(true);
      host.update(source());
      vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS);
      expect(host.getState().recording).toBeNull();
      // The old document's messages no longer count, and nothing is pending.
      recorded(1, typed("b"));
      frame.fromFrame(recording("id-1", true));
      nextFrame();
      expect(host.getState().recording).toBeNull();
      host.stopRecording();
      expect(frame.posted.some((message) => message.type === "stopRecording")).toBe(false);
    });

    it("ignores recordings of a document not composed to record", () => {
      const { frame, host } = setup();
      host.update(withSnapshot(checked));
      frame.fromFrame({ type: "ready", frameId: null });
      frame.fromFrame(recording("id-1", true));
      expect(host.getState().recording ?? null).toBeNull();
    });
  });

  describe("navigation away from the document", () => {
    const ready = (frame: ReturnType<typeof fakeFrame>) => {
      frame.fromFrame({ type: "ready", frameId: null });
    };
    /** Our document loads: its runtime says ready (delivered before or after `load`). */
    const loadOurs = (frame: ReturnType<typeof fakeFrame>, readyFirst = false) => {
      if (readyFirst) ready(frame);
      frame.fireLoad();
      if (!readyFirst) ready(frame);
    };

    it("never checks the load of the srcdoc itself, however busy the page is", () => {
      const { frame, host } = setup();
      host.update(source());
      // A page busy for 3 s answers nothing, but its runtime said ready before page code ran.
      loadOurs(frame);
      vi.advanceTimersByTime(3000 + NAVIGATION_CHECK_MS * 5);
      expect(frame.loads).toHaveLength(1);
      expect(host.getState().navigated).toBe(false);
      expect(frame.posted.filter((message) => message.type === "ping")).toEqual([]);
    });

    it("accepts a page reloading itself: the extra load brings its own ready", () => {
      const { frame, host } = setup();
      host.update(source());
      loadOurs(frame, true);
      frame.fireLoad();
      vi.advanceTimersByTime(NAVIGATION_CHECK_MS - 1);
      ready(frame);
      vi.advanceTimersByTime(NAVIGATION_CHECK_MS * 5);
      expect(frame.loads).toHaveLength(1);
      expect(host.getState().navigated).toBe(false);
    });

    it("reloads the document and flags the frame when an extra load brings no ready", () => {
      const { frame, host } = setup();
      host.update(source());
      loadOurs(frame);
      // The page navigates: the browser shows another document (or its error page).
      frame.fireLoad();
      vi.advanceTimersByTime(NAVIGATION_CHECK_MS - 1);
      expect(frame.loads).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(frame.loads).toHaveLength(2);
      expect(frame.loads[1]).toBe(frame.loads[0]);
      expect(host.getState().navigated).toBe(true);

      // The restored document runs; the flag stays until an edit reloads the page.
      loadOurs(frame);
      vi.advanceTimersByTime(NAVIGATION_CHECK_MS * 2);
      expect(frame.loads).toHaveLength(2);
      expect(host.getState().navigated).toBe(true);
      host.update(source({ html: "<p>edited</p>" }));
      vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS);
      expect(frame.loads).toHaveLength(3);
      expect(host.getState().navigated).toBe(false);
    });

    it("restores once until the next edit, even when the restored page runs before leaving", () => {
      const { frame, host } = setup();
      host.update(source());
      loadOurs(frame);
      frame.fireLoad();
      vi.advanceTimersByTime(NAVIGATION_CHECK_MS);
      expect(frame.loads).toHaveLength(2);
      // The restored page starts normally, then navigates again after a delay.
      loadOurs(frame);
      vi.advanceTimersByTime(5000);
      frame.fireLoad();
      vi.advanceTimersByTime(NAVIGATION_CHECK_MS * 5);
      expect(frame.loads).toHaveLength(2);
      expect(host.getState().navigated).toBe(true);

      // An edit is new content: the next navigation is restored again.
      host.update(source({ html: "<p>edited</p>" }));
      vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS);
      expect(frame.loads).toHaveLength(3);
      loadOurs(frame);
      frame.fireLoad();
      vi.advanceTimersByTime(NAVIGATION_CHECK_MS);
      expect(frame.loads).toHaveLength(4);
    });

    it("restores once on a switch to another document with other content", () => {
      const { frame, host } = setup();
      host.update(source(), "doc-a");
      loadOurs(frame);
      frame.fireLoad();
      vi.advanceTimersByTime(NAVIGATION_CHECK_MS);
      expect(frame.loads).toHaveLength(2);
      host.update(source({ html: "<p>b</p>" }), "doc-b");
      vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS);
      expect(frame.loads).toHaveLength(3);
      loadOurs(frame);
      frame.fireLoad();
      vi.advanceTimersByTime(NAVIGATION_CHECK_MS);
      expect(frame.loads).toHaveLength(4);
    });

    it("flags a navigation of a page whose runtime never started, without a reload loop", () => {
      const { frame, host } = setup();
      host.update(source());
      // The runtime script failed: the srcdoc load comes without ready, which is no navigation.
      frame.fireLoad();
      vi.advanceTimersByTime(NAVIGATION_CHECK_MS * 5);
      expect(host.getState().navigated).toBe(false);
      // The page navigates: a second load for the same srcdoc, still without ready.
      frame.fireLoad();
      vi.advanceTimersByTime(NAVIGATION_CHECK_MS);
      expect(host.getState().navigated).toBe(true);
      expect(frame.loads).toHaveLength(2);
      // The restored document navigates again: flagged only.
      frame.fireLoad();
      frame.fireLoad();
      vi.advanceTimersByTime(NAVIGATION_CHECK_MS * 5);
      expect(frame.loads).toHaveLength(2);
      expect(host.getState().navigated).toBe(true);
    });

    it("loads an edit made during a pending check as new content, not as a restore", () => {
      const { frame, host } = setup();
      host.update(source());
      loadOurs(frame);
      frame.fireLoad();
      vi.advanceTimersByTime(NAVIGATION_CHECK_MS - 100);
      host.update(source({ html: "<p>edited</p>" }));
      vi.advanceTimersByTime(100);
      expect(frame.loads).toHaveLength(2);
      expect(frame.loads[1]).toContain("<p>edited</p>");
      expect(host.getState().navigated).toBe(false);
      vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS);
      expect(frame.loads).toHaveLength(2);

      // Its one restore is still available.
      loadOurs(frame);
      frame.fireLoad();
      vi.advanceTimersByTime(NAVIGATION_CHECK_MS);
      expect(frame.loads).toHaveLength(3);
      expect(host.getState().navigated).toBe(true);
    });

    it("does not let a duplicate ready of an earlier load hide a later navigation", () => {
      const { frame, host } = setup();
      host.update(source());
      loadOurs(frame);
      // A late or repeated ready of the same document.
      ready(frame);
      vi.advanceTimersByTime(NAVIGATION_CHECK_MS + 1);
      frame.fireLoad();
      vi.advanceTimersByTime(NAVIGATION_CHECK_MS);
      expect(frame.loads).toHaveLength(2);
      expect(host.getState().navigated).toBe(true);
    });

    it("accepts a self-reload that runs after a first load whose runtime failed", () => {
      const { frame, host } = setup();
      host.update(source());
      frame.fireLoad();
      vi.advanceTimersByTime(1000);
      // The page reloads itself and its runtime starts this time (ready before or after load).
      loadOurs(frame, true);
      vi.advanceTimersByTime(1000);
      loadOurs(frame);
      vi.advanceTimersByTime(NAVIGATION_CHECK_MS * 5);
      expect(frame.loads).toHaveLength(1);
      expect(host.getState().navigated).toBe(false);
    });

    it("drops the pending check on dispose", () => {
      const { frame, host } = setup();
      host.update(source());
      loadOurs(frame);
      frame.fireLoad();
      host.dispose();
      vi.advanceTimersByTime(NAVIGATION_CHECK_MS * 2);
      expect(frame.loads).toHaveLength(1);
      expect(host.getState().navigated).toBe(false);
    });
  });

  describe("thumbnails", () => {
    const image = pngHeader(10, 10);
    const captures = (posted: HostMessage[]) =>
      posted.filter((message) => message.type === "capture");
    const ready = (frame: ReturnType<typeof fakeFrame>) => {
      frame.fromFrame({ type: "ready", frameId: null });
    };

    it("asks after every load and sheet swap and passes on only the latest answer", () => {
      const onThumbnail = vi.fn();
      const { frame, host } = setup({ onThumbnail });
      const first = source();
      host.setCaptureTarget(target("slot"));
      host.update(first);
      ready(frame);
      expect(captures(frame.posted)).toEqual([
        expect.objectContaining({ type: "capture", frameId: "id-1", seq: 1 }),
      ]);
      frame.fromFrame({ type: "thumbnail", frameId: "id-1", seq: 1, image });
      expect(onThumbnail).toHaveBeenLastCalledWith(image, first, target("slot"));

      // A sheet swap asks again (once the interval passed); the earlier answer is stale.
      const styled = source({ css: "main { color: red }" });
      host.update(styled);
      host.update(styled);
      vi.advanceTimersByTime(CAPTURE_MIN_INTERVAL_MS);
      expect(captures(frame.posted)).toHaveLength(2);
      frame.fromFrame({ type: "thumbnail", frameId: "id-1", seq: 1, image });
      expect(onThumbnail).toHaveBeenCalledTimes(1);
      frame.fromFrame({ type: "thumbnail", frameId: "id-1", seq: 2, image });
      expect(onThumbnail).toHaveBeenLastCalledWith(image, styled, target("slot"));

      // While a reload is pending the document no longer shows the latest input.
      vi.advanceTimersByTime(CAPTURE_MIN_INTERVAL_MS);
      host.update(source({ css: "main { color: blue }" }));
      host.update(source({ html: "<p>new</p>" }));
      frame.fromFrame({ type: "thumbnail", frameId: "id-1", seq: 3, image });
      expect(onThumbnail).toHaveBeenCalledTimes(2);
      vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS);
      ready(frame);
      vi.advanceTimersByTime(CAPTURE_MIN_INTERVAL_MS);
      expect(captures(frame.posted).at(-1)).toMatchObject({ frameId: "id-2", seq: 4 });
    });

    it("passes on a repeated answer exactly once", () => {
      const onThumbnail = vi.fn();
      const { frame, host } = setup({ onThumbnail });
      host.setCaptureTarget(target("slot"));
      host.update(source());
      ready(frame);
      for (let count = 0; count < 3; count += 1) {
        frame.fromFrame({ type: "thumbnail", frameId: "id-1", seq: 1, image });
      }
      expect(onThumbnail).toHaveBeenCalledTimes(1);
    });

    it("drops a late answer after a resize or a page switch and asks again", () => {
      const onThumbnail = vi.fn();
      const { frame, host } = setup({ onThumbnail });
      const pageA = source({ html: "<p>A</p>" });
      host.setCaptureTarget(target("page A at 400x300", "A"));
      host.update(pageA, "A");
      ready(frame);
      // Resized before the answer arrived: the answer belongs to the old size.
      host.setCaptureTarget(target("page A at 400x500", "A"));
      frame.fromFrame({ type: "thumbnail", frameId: "id-1", seq: 1, image });
      expect(onThumbnail).not.toHaveBeenCalled();
      // Asked again for the new size once the interval passed.
      vi.advanceTimersByTime(CAPTURE_MIN_INTERVAL_MS);
      expect(captures(frame.posted).at(-1)).toMatchObject({ seq: 2 });

      // Switched to another page before the answer arrived: it belongs to page A.
      const pageB = source({ html: "<p>B</p>" });
      host.setCaptureTarget(target("page B at 400x500", "B"));
      host.update(pageB, "B");
      frame.fromFrame({ type: "thumbnail", frameId: "id-1", seq: 2, image });
      expect(onThumbnail).not.toHaveBeenCalled();
      vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS);
      ready(frame);
      vi.advanceTimersByTime(CAPTURE_MIN_INTERVAL_MS);
      const last = captures(frame.posted).at(-1);
      expect(last).toMatchObject({ frameId: "id-2", seq: 3 });
      frame.fromFrame({ type: "thumbnail", frameId: "id-2", seq: 3, image });
      expect(onThumbnail).toHaveBeenCalledTimes(1);
      expect(onThumbnail).toHaveBeenLastCalledWith(image, pageB, target("page B at 400x500", "B"));
    });

    it("captures nothing for a page whose source has not arrived yet", () => {
      const onThumbnail = vi.fn();
      const { frame, host } = setup({ onThumbnail });
      host.setCaptureTarget(target("page A", "A"));
      host.update(source({ html: "<p>A</p>" }), "A");
      ready(frame);
      expect(captures(frame.posted)).toHaveLength(1);
      // The frame switched to page B, whose source is still syncing: the iframe shows page A.
      host.setCaptureTarget(target("page B", "B"));
      frame.fromFrame({ type: "thumbnail", frameId: "id-1", seq: 1, image });
      vi.advanceTimersByTime(30 * CAPTURE_MIN_INTERVAL_MS);
      expect(captures(frame.posted)).toHaveLength(1);
      // Back and forth while it still syncs: page A's pixels never go to page B.
      host.setCaptureTarget(target("page A", "A"));
      vi.advanceTimersByTime(CAPTURE_MIN_INTERVAL_MS);
      host.setCaptureTarget(target("page B", "B"));
      frame.fromFrame({ type: "thumbnail", frameId: "id-1", seq: 2, image });
      expect(onThumbnail).not.toHaveBeenCalled();

      // Page B's source arrives (same markup, other styles): now the iframe shows page B.
      const pageB = source({ html: "<p>A</p>", css: "p { color: red }" });
      host.update(pageB, "B");
      vi.advanceTimersByTime(CAPTURE_MIN_INTERVAL_MS);
      const last = captures(frame.posted).at(-1);
      expect(last).toMatchObject({ seq: 3 });
      frame.fromFrame({ type: "thumbnail", frameId: "id-1", seq: 3, image });
      expect(onThumbnail).toHaveBeenCalledExactlyOnceWith(image, pageB, target("page B", "B"));
    });

    it("asks at most once per interval, also when the page keeps sending ready", () => {
      const { frame, host } = setup({ onThumbnail: vi.fn() });
      host.setCaptureTarget(target("slot"));
      host.update(source());
      ready(frame);
      expect(frame.posted.filter((message) => message.type === "init")).toHaveLength(1);
      // Handshakes the host did not ask for (page script, self reloads) are rate limited too.
      for (let count = 0; count < 20; count += 1) ready(frame);
      for (let count = 0; count < 20; count += 1) host.setCaptureTarget(target(`slot ${count}`));
      expect(frame.posted.filter((message) => message.type === "init")).toHaveLength(2);
      expect(captures(frame.posted)).toHaveLength(1);
      vi.advanceTimersByTime(HANDSHAKE_MIN_INTERVAL_MS);
      expect(frame.posted.filter((message) => message.type === "init")).toHaveLength(3);
      expect(captures(frame.posted)).toHaveLength(2);
      vi.advanceTimersByTime(10 * CAPTURE_MIN_INTERVAL_MS);
      expect(captures(frame.posted).length).toBeLessThanOrEqual(3);
    });

    it("rejects images that are not bounded bitmaps", () => {
      const onThumbnail = vi.fn();
      const { frame, host } = setup({ onThumbnail });
      host.setCaptureTarget(target("slot"));
      host.update(source());
      ready(frame);
      for (const bad of [
        "data:text/html,x",
        "data:image/svg+xml;charset=utf-8,%3Csvg%3E%3C%2Fsvg%3E",
        pngHeader(4096, 4096),
      ]) {
        frame.fromFrame({ type: "thumbnail", frameId: "id-1", seq: 1, image: bad });
      }
      expect(onThumbnail).not.toHaveBeenCalled();
    });

    it("asks for nothing without a thumbnail receiver or a target", () => {
      const { frame, host } = setup();
      host.setCaptureTarget(target("slot"));
      host.update(source());
      ready(frame);
      host.update(source({ css: "main { color: red }" }));
      expect(captures(frame.posted)).toEqual([]);
      const other = setup({ onThumbnail: vi.fn() });
      other.host.update(source());
      ready(other.frame);
      expect(captures(other.frame.posted)).toEqual([]);
    });
  });

  describe("frame modes", () => {
    const RECT = { x: 0, y: 60, width: 400, height: 40 };

    it("sends the mode and keeps the rect map current in edit mode only", () => {
      const { frame, host } = setup();
      host.update(source());
      frame.fromFrame({ type: "ready", frameId: null });
      frame.fromFrame({ type: "rects", frameId: "id-1", seq: null, rects: {}, truncated: false });
      expect(host.getState().rects).toBeNull();

      host.setMode("edit");
      expect(frame.posted.slice(1)).toEqual([
        expect.objectContaining({ type: "setMode", frameId: "id-1", mode: "edit" }),
        expect.objectContaining({ type: "subscribeRects", enabled: true }),
      ]);
      const rects = { a1b2c3d4: [RECT] };
      frame.fromFrame({ type: "rects", frameId: "id-1", seq: null, rects, truncated: false });
      expect(host.getState().rects).toEqual(rects);

      host.setMode("interact");
      expect(frame.posted.slice(-2)).toEqual([
        expect.objectContaining({ type: "setMode", mode: "interact" }),
        expect.objectContaining({ type: "subscribeRects", enabled: false }),
      ]);
      expect(host.getState().rects).toBeNull();
    });

    it("switches between full comment measurements and prototype hotspots", () => {
      const { frame, host } = setup();
      host.update(source());
      frame.fromFrame({ type: "ready", frameId: null });
      host.setTrackRects("all");
      expect(frame.posted.at(-1)).toMatchObject({
        type: "subscribeRects",
        enabled: true,
        all: true,
      });
      host.setTrackRects(true);
      expect(frame.posted.at(-1)).toMatchObject({
        type: "subscribeRects",
        enabled: true,
        all: false,
      });
    });

    it("keeps the rect map current in any mode while rects are tracked", () => {
      const { frame, host } = setup();
      host.update(source());
      frame.fromFrame({ type: "ready", frameId: null });
      host.setTrackRects(true);
      expect(frame.posted.at(-1)).toMatchObject({ type: "subscribeRects", enabled: true });
      const rects = { a1b2c3d4: [RECT] };
      frame.fromFrame({ type: "rects", frameId: "id-1", seq: null, rects, truncated: false });
      expect(host.getState().rects).toEqual(rects);

      host.setMode("edit");
      host.setMode("board");
      expect(frame.posted.at(-1)).toMatchObject({ type: "subscribeRects", enabled: true });
      expect(host.getState().rects).toEqual(rects);

      host.setTrackRects(false);
      expect(frame.posted.at(-1)).toMatchObject({ type: "subscribeRects", enabled: false });
      expect(host.getState().rects).toBeNull();
    });

    it("subscribes a reloaded document to rects while they are tracked", () => {
      const { frame, host } = setup();
      host.setTrackRects(true);
      host.update(source());
      frame.fromFrame({ type: "ready", frameId: null });
      expect(frame.posted.map((message) => message.type)).toEqual([
        "init",
        "setMode",
        "subscribeRects",
      ]);
      expect(frame.posted.at(-1)).toMatchObject({ enabled: true });
    });

    it("sends the mode and a waiting pick again to a reloaded document", () => {
      const { frame, host } = setup();
      host.update(source());
      host.setMode("edit");
      host.selectAt({ x: 10, y: 70 });
      expect(frame.posted).toEqual([]);
      frame.fromFrame({ type: "ready", frameId: null });
      expect(frame.posted.map((message) => message.type)).toEqual([
        "init",
        "setMode",
        "subscribeRects",
        "selectAt",
      ]);
      expect(frame.posted.at(-1)).toMatchObject({ x: 10, y: 70 });

      host.update(source({ html: "<p>new</p>" }));
      vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS);
      frame.fromFrame({ type: "ready", frameId: null });
      expect(frame.posted.slice(4).map((message) => message.type)).toEqual([
        "init",
        "setMode",
        "subscribeRects",
      ]);
    });

    it("matches comment picks to the latest request without entering edit mode", async () => {
      const { frame, host } = setup();
      host.update(source());
      frame.fromFrame({ type: "ready", frameId: null });
      const old = host.commentAt({ x: 1, y: 2 });
      const pick = host.commentAt({ x: 20, y: 10 });
      expect(frame.posted.at(-1)).toMatchObject({ type: "commentAt", seq: 2, x: 20, y: 10 });
      frame.fromFrame({
        type: "commentTarget",
        frameId: "id-1",
        seq: 1,
        vid: "stale001",
        rect: RECT,
      });
      frame.fromFrame({
        type: "commentTarget",
        frameId: "id-1",
        seq: 2,
        vid: "button01",
        rect: RECT,
      });
      expect(await old).toBeNull();
      expect(await pick).toEqual({ vid: "button01", rect: RECT });
      const missing = host.commentAt({ x: 20, y: 10 });
      vi.advanceTimersByTime(501);
      expect(await missing).toBeNull();
    });

    it("passes selected elements on in edit mode and Escape outside board mode", () => {
      const selected: unknown[] = [];
      let escapes = 0;
      const { frame, host } = setup({
        onElementSelected: (element) => selected.push(element),
        onEscape: () => {
          escapes += 1;
        },
      });
      host.update(source());
      frame.fromFrame({ type: "ready", frameId: null });
      const element = { vid: null, rect: RECT, tag: "div" };
      frame.fromFrame({ type: "elementSelected", frameId: "id-1", ...element });
      frame.fromFrame({ type: "escape", frameId: "id-1" });
      expect(selected).toEqual([]);
      expect(escapes).toBe(0);

      host.setMode("edit");
      frame.fromFrame({ type: "elementSelected", frameId: "id-1", ...element });
      frame.fromFrame({ type: "elementSelected", frameId: "id-1", ...element, tag: "" });
      frame.fromFrame({ type: "escape", frameId: "id-1" });
      expect(selected).toEqual([element]);
      expect(escapes).toBe(1);
    });
  });

  describe("inspection", () => {
    const PROPS = ["display", "padding-top"] as const;
    const info = (vid: string, display = "flex") => ({
      vid,
      tag: "div",
      attributes: [],
      text: "",
      textOnly: true,
      styles: { display, "padding-top": "8px" },
      rect: { x: 0, y: 0, width: 100, height: 40 },
      parent: null,
    });
    const requests = (posted: HostMessage[]) =>
      posted.filter(
        (message): message is Extract<HostMessage, { type: "getElementInfo" }> =>
          message.type === "getElementInfo",
      );

    it("asks for the target once the runtime runs and keeps the answer", () => {
      const { frame, host } = setup();
      host.update(source());
      const target = { vid: "a1b2c3d4", properties: PROPS };
      host.inspect(target);
      expect(requests(frame.posted)).toEqual([]);
      frame.fromFrame({ type: "ready", frameId: null });
      expect(requests(frame.posted)).toEqual([
        expect.objectContaining({ frameId: "id-1", vid: "a1b2c3d4", properties: [...PROPS] }),
      ]);
      const seq = requests(frame.posted)[0]!.seq;
      frame.fromFrame({ type: "elementInfo", frameId: "id-1", seq, info: info("a1b2c3d4") });
      expect(host.getState().inspected).toEqual({ vid: "a1b2c3d4", info: info("a1b2c3d4") });
      // A repeated answer changes nothing.
      frame.fromFrame({ type: "elementInfo", frameId: "id-1", seq, info: info("a1b2c3d4", "x") });
      expect(host.getState().inspected?.info?.styles.display).toBe("flex");
    });

    it("asks for the tokens used only when the target wants them", () => {
      const { frame, host } = setup();
      host.update(source());
      frame.fromFrame({ type: "ready", frameId: null });
      host.inspect({ vid: "a1b2c3d4", properties: PROPS });
      expect(requests(frame.posted)[0]).not.toHaveProperty("tokens");
      host.inspect({ vid: "a1b2c3d4", properties: PROPS, tokens: true });
      const first = requests(frame.posted)[0]!.seq;
      frame.fromFrame({ type: "elementInfo", frameId: "id-1", seq: first, info: info("a1b2c3d4") });
      expect(requests(frame.posted).at(-1)).toMatchObject({ vid: "a1b2c3d4", tokens: true });
    });

    it("asks again after sheet swaps, layout changes and reloads, one request at a time", () => {
      const { frame, host } = setup();
      host.update(source());
      frame.fromFrame({ type: "ready", frameId: null });
      host.setMode("edit");
      host.inspect({ vid: "a1b2c3d4", properties: PROPS });
      expect(requests(frame.posted)).toHaveLength(1);
      // In flight: the swap and the layout change wait for its answer, then ask once.
      host.update(source({ managedCss: ".virta-a1b2c3d4{display:grid}" }));
      frame.fromFrame({ type: "rects", frameId: "id-1", seq: null, rects: {}, truncated: false });
      expect(requests(frame.posted)).toHaveLength(1);
      const first = requests(frame.posted)[0]!.seq;
      frame.fromFrame({ type: "elementInfo", frameId: "id-1", seq: first, info: info("a1b2c3d4") });
      expect(requests(frame.posted)).toHaveLength(2);
      const second = requests(frame.posted)[1]!.seq;
      const grid = info("a1b2c3d4", "grid");
      frame.fromFrame({ type: "elementInfo", frameId: "id-1", seq: second, info: grid });
      expect(host.getState().inspected?.info).toEqual(grid);
      expect(requests(frame.posted)).toHaveLength(2);

      host.update(source({ html: "<p>new</p>" }));
      vi.advanceTimersByTime(RELOAD_DEBOUNCE_MS);
      frame.fromFrame({ type: "ready", frameId: null });
      expect(requests(frame.posted).at(-1)).toMatchObject({ frameId: "id-2" });
    });

    it("drops answers for an earlier target or another vid, and clears on null", () => {
      const { frame, host } = setup();
      host.update(source());
      frame.fromFrame({ type: "ready", frameId: null });
      host.inspect({ vid: "a1b2c3d4", properties: PROPS });
      host.inspect({ vid: "b2c3d4e5", properties: PROPS });
      const first = requests(frame.posted)[0]!.seq;
      frame.fromFrame({ type: "elementInfo", frameId: "id-1", seq: first, info: info("a1b2c3d4") });
      expect(host.getState().inspected ?? null).toBeNull();
      const second = requests(frame.posted).at(-1)!;
      expect(second.vid).toBe("b2c3d4e5");
      // The page forged an answer for another element.
      frame.fromFrame({
        type: "elementInfo",
        frameId: "id-1",
        seq: second.seq,
        info: info("a1b2c3d4"),
      });
      expect(host.getState().inspected).toEqual({ vid: "b2c3d4e5", info: null });

      host.inspect(null);
      expect(host.getState().inspected ?? null).toBeNull();
      const count = requests(frame.posted).length;
      host.update(source({ managedCss: ".x{}" }));
      expect(requests(frame.posted)).toHaveLength(count);
    });

    it("asks again when an answer never comes", () => {
      const { frame, host } = setup();
      host.update(source());
      frame.fromFrame({ type: "ready", frameId: null });
      host.inspect({ vid: "a1b2c3d4", properties: PROPS });
      expect(requests(frame.posted)).toHaveLength(1);
      vi.advanceTimersByTime(INSPECT_TIMEOUT_MS - 1);
      expect(requests(frame.posted)).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(requests(frame.posted)).toHaveLength(2);
      const late = requests(frame.posted)[0]!.seq;
      frame.fromFrame({ type: "elementInfo", frameId: "id-1", seq: late, info: info("a1b2c3d4") });
      expect(host.getState().inspected ?? null).toBeNull();
      const retry = requests(frame.posted)[1]!.seq;
      frame.fromFrame({ type: "elementInfo", frameId: "id-1", seq: retry, info: info("a1b2c3d4") });
      expect(host.getState().inspected?.info).toEqual(info("a1b2c3d4"));
    });

    it("throttles layout changes and keeps an unchanged answer", () => {
      const { frame, host } = setup();
      host.update(source());
      frame.fromFrame({ type: "ready", frameId: null });
      host.setMode("edit");
      host.inspect({ vid: "a1b2c3d4", properties: PROPS });
      const first = requests(frame.posted)[0]!.seq;
      frame.fromFrame({ type: "elementInfo", frameId: "id-1", seq: first, info: info("a1b2c3d4") });
      const answered = host.getState();
      const rects = () =>
        frame.fromFrame({ type: "rects", frameId: "id-1", seq: null, rects: {}, truncated: false });
      for (let i = 0; i < 5; i++) rects();
      expect(requests(frame.posted)).toHaveLength(1);
      vi.advanceTimersByTime(INSPECT_THROTTLE_MS);
      expect(requests(frame.posted)).toHaveLength(2);
      const second = requests(frame.posted)[1]!.seq;
      frame.fromFrame({
        type: "elementInfo",
        frameId: "id-1",
        seq: second,
        info: info("a1b2c3d4"),
      });
      // Same values: the state (and every panel reading it) is left alone.
      expect(host.getState().inspected).toBe(answered.inspected);
    });
  });
});
