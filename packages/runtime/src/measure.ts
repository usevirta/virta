import { createThrottle } from "./throttle";
import type { FrameMessageBody } from "./messages";

export const SIZE_INTERVAL_MS = 50;

export interface DocumentSize {
  width: number;
  height: number;
}

/** Bottom edge of an element's margin box, relative to the document. */
function bottomOf(element: Element, win: Window, contentHeight: number): number {
  const rect = element.getBoundingClientRect();
  const marginBottom = parseFloat(win.getComputedStyle(element).marginBottom) || 0;
  return rect.top + win.scrollY + Math.max(rect.height, contentHeight) + marginBottom;
}

/**
 * Size of the document content. The height comes from the boxes of `<html>` and `<body>` (plus
 * the body's overflowing descendants), never from `documentElement.scrollHeight`, which is at least
 * the viewport height: a frame grown to fit its content would then never shrink back. Content
 * sized in viewport units still follows the frame, and settles once the frame matches it.
 * Absolutely positioned elements without a positioned ancestor are not counted.
 */
export function measureDocument(doc: Document): DocumentSize {
  const win = doc.defaultView as Window;
  const root = doc.documentElement;
  const body = doc.body;
  const height = Math.max(
    bottomOf(root, win, 0),
    body ? bottomOf(body, win, body.scrollHeight) : 0,
  );
  return { width: Math.ceil(root.scrollWidth), height: Math.ceil(height) };
}

/**
 * Calls `onChange` when the layout may have changed: element resizes, DOM mutations, viewport
 * resizes and late loads (images, fonts). Needs the body, so call it after `DOMContentLoaded`.
 */
export function observeLayout(win: Window, onChange: () => void): void {
  const scope = win as Window & typeof globalThis;
  const doc = win.document;
  const resizes = new scope.ResizeObserver(onChange);
  resizes.observe(doc.documentElement);
  if (doc.body) {
    resizes.observe(doc.body);
  }
  new scope.MutationObserver(onChange).observe(doc.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    characterData: true,
  });
  win.addEventListener("resize", onChange);
  win.addEventListener("load", onChange);
  doc.fonts?.addEventListener("loadingdone", onChange);
}

/** Returns a throttled function that posts a `size` message when the size changed. */
export function createSizeReporter(
  win: Window,
  post: (body: FrameMessageBody) => void,
): () => void {
  let last: DocumentSize | null = null;
  return createThrottle(
    win,
    () => {
      const size = measureDocument(win.document);
      if (last && last.width === size.width && last.height === size.height) {
        return;
      }
      last = size;
      post({ type: "size", ...size });
    },
    SIZE_INTERVAL_MS,
  );
}
