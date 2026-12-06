/**
 * Entry of the runtime bundle, loaded as a classic script in the frame `<head>` before any page
 * content (M1-18). Everything here runs synchronously so storage and error hooks exist before the
 * first page script; work that needs the DOM must wait for `DOMContentLoaded`.
 */
import { createCapture } from "./capture";
import { createChannel } from "./channel";
import { installErrorReporting } from "./errors";
import { createSizeReporter, observeLayout } from "./measure";
import { createSelection, isFrameMode } from "./select";
import { replaceSheet } from "./sheets";
import { installStorageShim } from "./storage-shim";
import { createRectsReporter } from "./vid-rects";

const STARTED = Symbol.for("virta.runtime");

function start(win: Window & { [STARTED]?: true }): void {
  if (win[STARTED]) {
    return;
  }
  Object.defineProperty(win, STARTED, { value: true });

  installStorageShim(win);
  const channel = createChannel(win);
  installErrorReporting(win, (body) => channel.post(body));
  channel.on("ping", (message) => {
    if (typeof message.seq === "number") {
      channel.post({ type: "pong", seq: message.seq });
    }
  });

  const post = channel.post.bind(channel);
  const capture = createCapture(win, post);
  channel.on("capture", (message) => {
    if (typeof message.seq === "number") {
      capture.request(message.seq);
    }
  });
  const rects = createRectsReporter(win, post);
  channel.on("requestRects", (message) => {
    if (typeof message.seq === "number") {
      rects.request(message.seq);
    }
  });
  channel.on("subscribeRects", (message) => {
    if (typeof message.enabled === "boolean") {
      rects.subscribe(message.enabled);
    }
  });
  const selection = createSelection(win, post);
  channel.on("setMode", (message) => {
    if (isFrameMode(message.mode)) {
      selection.setMode(message.mode);
    }
  });
  channel.on("selectAt", (message) => {
    if (Number.isFinite(message.x) && Number.isFinite(message.y)) {
      selection.selectAt(message.x, message.y);
    }
  });
  channel.on("replaceSheet", (message) => {
    if (typeof message.id === "string" && typeof message.css === "string") {
      replaceSheet(win.document, message.id, message.css);
    }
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
