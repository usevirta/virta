import { sleep } from "./actions/wait";
import { FRAME_MS } from "./determinism";
import type { VirtualClock } from "./determinism";

const STYLE_ATTRIBUTE = "data-virta-replay";
/** A frame of rendering. Throttled frames (offscreen on the canvas) may never paint: cap the wait. */
const FRAME_TIMEOUT_MS = 100;

function event(target: EventTarget, type: string): Promise<void> {
  return new Promise((resolve) => target.addEventListener(type, () => resolve(), { once: true }));
}

export interface PageWaitOptions {
  /** Longest wait for `load` (images and other subresources) after `DOMContentLoaded`, in ms. */
  loadTimeout?: number;
  /** Longest wait for the page to become idle, in ms. */
  idleTimeout?: number;
  /** Longest wait for fonts to load, in ms. */
  fontsTimeout?: number;
}

/**
 * Waits for `DOMContentLoaded` and `load`, so images are laid out, then for idle and for fonts
 * to load, together. Every wait but `DOMContentLoaded` is bounded by its own timeout.
 */
export async function waitForPage(
  doc: Document,
  { loadTimeout = 5000, idleTimeout = 2000, fontsTimeout = 5000 }: PageWaitOptions = {},
): Promise<void> {
  if (doc.readyState === "loading") await event(doc, "DOMContentLoaded");
  const win = doc.defaultView;
  if (win && doc.readyState !== "complete")
    await Promise.race([event(win, "load"), sleep(loadTimeout)]);
  const idle = new Promise<void>((resolve) => {
    if (win) win.requestIdleCallback(() => resolve(), { timeout: idleTimeout });
    else resolve();
  });
  await Promise.all([idle, Promise.race([doc.fonts.ready, sleep(fontsTimeout)])]);
}

// Taken when the module loads, before determinism puts the page's frames on its virtual clock.
// Undefined outside browsers, where this module may still be imported.
const nativeFrame: typeof requestAnimationFrame | undefined =
  typeof globalThis.requestAnimationFrame === "function"
    ? globalThis.requestAnimationFrame.bind(globalThis)
    : undefined;

function nextFrame(request: (callback: FrameRequestCallback) => number): Promise<void> {
  return new Promise((resolve) => {
    request(() => resolve());
    void sleep(FRAME_TIMEOUT_MS).then(resolve);
  });
}

/**
 * Lets the page react to an action: a microtask flush, then two animation frames (style, layout
 * and rAF callbacks have run). On a virtual clock the page's two frames are virtual (with the
 * timers due meanwhile) and two native frames follow for rendering.
 */
export async function settle(doc: Document, clock?: VirtualClock): Promise<void> {
  await Promise.resolve();
  await clock?.advance(2 * FRAME_MS);
  const win = doc.defaultView;
  if (!win) return;
  const request = clock && nativeFrame ? nativeFrame : win.requestAnimationFrame.bind(win);
  await nextFrame(request);
  await nextFrame(request);
}

/** Forces style and layout, so the next style change compares against an up-to-date state. */
function flushStyle(doc: Document): void {
  void doc.documentElement.getBoundingClientRect();
}

/**
 * Disables CSS transitions in the document (pseudo-elements included) with an injected style.
 * Returns the function that enables them again: styles are flushed first, so values changed
 * meanwhile do not start a transition from an old state.
 */
export function disableTransitions(doc: Document): () => void {
  const style = doc.createElement("style");
  style.setAttribute(STYLE_ATTRIBUTE, "");
  style.textContent = "*, *::before, *::after { transition: none !important; }";
  (doc.head ?? doc.documentElement).append(style);
  return () => {
    flushStyle(doc);
    style.remove();
    flushStyle(doc);
  };
}

/**
 * Brings every animation of the document to a stable state: finite ones to their end, infinite
 * ones (which have no end) paused at their start.
 */
export function finishAnimations(doc: Document): void {
  flushStyle(doc);
  for (const animation of doc.getAnimations()) {
    try {
      animation.finish();
    } catch {
      animation.pause();
      animation.currentTime = 0;
    }
  }
}
