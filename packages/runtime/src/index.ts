/**
 * Entry of the runtime bundle, loaded as a classic script in the frame `<head>` before any page
 * content (M1-18). Everything here runs synchronously so storage and error hooks exist before the
 * first page script; work that needs the DOM must wait for `DOMContentLoaded`.
 */
import { createCapture } from "./capture";
import { createChannel } from "./channel";
import { installDownloads } from "./download";
import { installErrorReporting } from "./errors";
import { createHtmlAttributes } from "./html-attrs";
import { getElementInfo } from "./inspect";
import { createSizeReporter, observeLayout } from "./measure";
import { createPrototype } from "./prototype";
import { createSelection, isFrameMode } from "./select";
import { replaceSheet } from "./sheets";
import { collectSmart } from "./smart-animate";
import { snapshotEngine, startSnapshot } from "./snapshot";
import { installStorageShim } from "./storage-shim";
import { installIcons } from "./system/virta-icon";
import { createRectsReporter } from "./vid-rects";

const STARTED = Symbol.for("virta.runtime");

function start(win: Window & { [STARTED]?: true }): void {
  if (win[STARTED]) {
    return;
  }
  Object.defineProperty(win, STARTED, { value: true });

  // Taken before any page script can touch the window (the host composed it before the runtime).
  const engine = snapshotEngine(win);
  installStorageShim(win);
  const channel = createChannel(win);
  const warn = installErrorReporting(win, (body) => channel.post(body));
  const manifest = win.document.documentElement.getAttribute("data-virta-icons");
  win.document.documentElement.removeAttribute("data-virta-icons");
  installIcons(manifest ? (JSON.parse(manifest) as Record<string, string>) : {}, warn);
  channel.on("ping", (message) => {
    if (typeof message.seq === "number") {
      channel.post({ type: "pong", seq: message.seq });
    }
  });

  const post = channel.post.bind(channel);
  if (win.parent !== win) installDownloads(win, post);
  const configurePrototype = createPrototype(win, post);
  const loaded = new Promise<void>((resolve) => {
    if (win.document.readyState === "complete") resolve();
    else win.addEventListener("load", () => resolve(), { once: true });
  });
  // Replay can dispatch synthetic clicks. Bind only once the destination state is applied.
  channel.on("setPrototype", ({ flows }) => {
    void replayed.then(() => {
      sources = configurePrototype(flows);
      rects.changed();
      if (Array.isArray(flows)) void loaded.then(() => post({ type: "flow:ready" }));
    });
  });
  channel.on("flow:collect", ({ seq }) => {
    if (Number.isSafeInteger(seq) && seq >= 0)
      post({ type: "flow:elements", seq, elements: collectSmart(win) });
  });
  const capture = createCapture(win, post);
  // Started last, once the runtime's own clocks are bound (see the end of `start`).
  let replayed: Promise<void> = Promise.resolve();
  channel.on("capture", (message) => {
    if (typeof message.seq === "number") {
      const seq = message.seq;
      // Thumbnails show the snapshot state, never a replay half done.
      void replayed.then(() => {
        capture.request(seq);
      });
    }
  });
  let sources: ReadonlySet<string> | undefined;
  let allRects = false;
  const rects = createRectsReporter(win, post, () => (allRects ? undefined : sources));
  channel.on("requestRects", (message) => {
    if (typeof message.seq === "number") {
      rects.request(message.seq);
    }
  });
  channel.on("subscribeRects", (message) => {
    if (typeof message.enabled === "boolean") {
      allRects = message.all === true;
      rects.subscribe(message.enabled);
    }
  });
  const selection = createSelection(win, post);
  channel.on("setMode", (message) => {
    if (isFrameMode(message.mode)) {
      selection.setMode(message.mode);
    }
  });
  channel.on("commentAt", ({ x, y, seq }) => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isSafeInteger(seq)) return;
    const target = win.document.elementFromPoint(x, y)?.closest("[data-vid]");
    const rect = target?.getBoundingClientRect();
    post({
      type: "commentTarget",
      seq,
      vid: target?.getAttribute("data-vid") ?? null,
      rect: rect ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null,
    });
  });
  channel.on("selectAt", (message) => {
    if (Number.isFinite(message.x) && Number.isFinite(message.y)) {
      selection.selectAt(message.x, message.y);
    }
  });
  channel.on("getElementInfo", (message) => {
    if (
      typeof message.seq === "number" &&
      typeof message.vid === "string" &&
      Array.isArray(message.properties)
    ) {
      const info = getElementInfo(win, message.vid, message.properties, message.tokens);
      channel.post({ type: "elementInfo", seq: message.seq, info });
    }
  });
  channel.on("replaceSheet", (message) => {
    if (typeof message.id === "string" && typeof message.css === "string") {
      replaceSheet(win.document, message.id, message.css);
      // Rules forced by a `forceState` follow the new sheet (only a replay can force any).
      engine?.refreshPseudoRules(win.document);
    }
  });

  channel.on("setElementClass", ({ vid, value }) => {
    if (typeof vid !== "string" || !/^[a-z0-9]{8}$/i.test(vid)) return;
    const element = win.document.querySelector(`[data-vid="${vid}"]`);
    if (value === null) element?.removeAttribute("class");
    else if (typeof value === "string") element?.setAttribute("class", value);
  });

  const setHtmlAttributes = createHtmlAttributes(win.document);
  channel.on("setHtmlAttributes", (message) => {
    setHtmlAttributes(message.attributes);
  });

  // Still before any page script. The error reporter and the throttles above keep the native
  // clocks they bound, so a deterministic page's virtual clock never delays them.
  const snapshot = startSnapshot(win, post, engine);
  replayed = snapshot.replayed;
  channel.on("stopRecording", () => {
    snapshot.stopRecording();
  });

  // Measurement needs the body (M1-18: the runtime runs from <head>).
  const startMeasuring = (): void => {
    const reportSize = createSizeReporter(win, post);
    observeLayout(win, () => {
      reportSize();
      rects.changed();
      capture.changed();
    });
    // Scrolling inside nested scroll containers moves rects without resizing anything.
    win.addEventListener("scroll", () => rects.changed(), { capture: true, passive: true });
    reportSize();
  };
  if (win.document.readyState === "loading") {
    win.document.addEventListener("DOMContentLoaded", startMeasuring, { once: true });
  } else {
    startMeasuring();
  }
}

start(window);
