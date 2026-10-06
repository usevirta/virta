import { MAX_RECTS, MAX_VID_LENGTH } from "./messages";
import { createThrottle } from "./throttle";
import type { FrameMessageBody, VidRect } from "./messages";

export const RECTS_INTERVAL_MS = 50;

export interface VidRectMap {
  rects: Record<string, VidRect[]>;
  truncated: boolean;
}

/**
 * Border boxes of the `[data-vid]` elements, relative to the document. Elements without a layout
 * box (`display: none`, `display: contents`, detached) are left out; a vid shared by several
 * elements maps to all their rects in document order.
 */
export function collectVidRects(doc: Document, limit = MAX_RECTS): VidRectMap {
  const win = doc.defaultView as Window;
  const scrollX = win.scrollX;
  const scrollY = win.scrollY;
  const rects: Record<string, VidRect[]> = Object.create(null) as Record<string, VidRect[]>;
  let count = 0;
  for (const element of doc.querySelectorAll("[data-vid]")) {
    const vid = element.getAttribute("data-vid") ?? "";
    if (vid === "" || vid.length > MAX_VID_LENGTH || element.getClientRects().length === 0) {
      continue;
    }
    if (count === limit) {
      return { rects, truncated: true };
    }
    count++;
    const box = element.getBoundingClientRect();
    const rect = {
      x: box.left + scrollX,
      y: box.top + scrollY,
      width: box.width,
      height: box.height,
    };
    (rects[vid] ??= []).push(rect);
  }
  return { rects, truncated: false };
}

export interface RectsReporter {
  /** Answers a `requestRects` right away. */
  request(seq: number): void;
  /** Starts or stops change-driven updates; starting sends a map right away. */
  subscribe(enabled: boolean): void;
  /** Layout may have changed: sends a throttled update when subscribed. */
  changed(): void;
}

export function createRectsReporter(
  win: Window,
  post: (body: FrameMessageBody) => void,
): RectsReporter {
  let subscribed = false;
  const send = (seq: number | null): void => {
    post({ type: "rects", seq, ...collectVidRects(win.document) });
  };
  const update = createThrottle(
    win,
    () => {
      if (subscribed) {
        send(null);
      }
    },
    RECTS_INTERVAL_MS,
  );
  return {
    request: send,
    subscribe(enabled) {
      subscribed = enabled;
      if (enabled) {
        send(null);
      }
    },
    changed() {
      if (subscribed) {
        update();
      }
    },
  };
}
