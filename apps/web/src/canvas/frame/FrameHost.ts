import { SHEET_IDS } from "@virta/render/parts";
import {
  hostMessage,
  postToFrame,
  readFrameMessage,
  type FrameErrorKind,
  type FrameMessage,
} from "@virta/runtime/protocol";
import type { Page, PageSource } from "@virta/schema";

/**
 * Sandbox of every frame iframe (03 · Rendering): scripts and forms run, but the document keeps
 * an opaque origin. `allow-same-origin` must never be added: together with `allow-scripts` it
 * would let page code reach the editor's cookies, storage and DOM.
 */
export const FRAME_SANDBOX = "allow-scripts allow-forms";

/** Page code never learns the editor's URL through the `Referer` header of its requests. */
export const FRAME_REFERRER_POLICY = "no-referrer";

/** Edits to `html`, `js` or page meta recompose and reload the document after this pause. */
export const RELOAD_DEBOUNCE_MS = 300;

/** Auto height never grows past this (board units); taller content is cut and flagged. */
export const MAX_AUTO_HEIGHT = 20_000;

/** Thumbnails are asked for at most this often per frame; later requests wait their turn. */
export const CAPTURE_MIN_INTERVAL_MS = 1000;

/**
 * A `ready` the host did not cause (the page navigated or reloaded itself, or page script posted
 * it) is handled at most this often; later ones wait their turn.
 */
export const HANDSHAKE_MIN_INTERVAL_MS = 1000;

/** Errors kept per document; later ones only increase the suppressed count. */
export const MAX_FRAME_ERRORS = 50;

/** Everything a frame document is composed from. */
export type FrameDocumentInput = {
  source: PageSource;
  meta?: Page["meta"];
};

/** A JS error reported by the page (uncaught exception, rejection or `console.error`). */
export type FrameError = {
  kind: FrameErrorKind;
  message: string;
  source?: string;
  line?: number;
};

export type FrameHostState = {
  /** Content height measured by the runtime, capped at `MAX_AUTO_HEIGHT`; null until reported. */
  height: number | null;
  /** The content is taller than `MAX_AUTO_HEIGHT`. */
  capped: boolean;
  errors: readonly FrameError[];
  /** Errors the runtime or the host dropped (rate limit, `MAX_FRAME_ERRORS`). */
  suppressed: number;
};

/** The part of `window` that delivers frame messages. */
export type MessageTarget = {
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  removeEventListener(type: "message", listener: (event: MessageEvent) => void): void;
};

/**
 * What thumbnails are captured for. `documentId` names the document (page source) the capture
 * must show: nothing is captured until the iframe actually shows that document.
 */
export type CaptureTarget = { documentId: string };

export type FrameHostOptions<Target extends CaptureTarget = CaptureTarget> = {
  iframe: HTMLIFrameElement;
  /** Builds the `srcdoc` (`composeFrameDocument` in the editor). */
  compose: (input: FrameDocumentInput) => string;
  /** Where frame messages arrive: the editor window. */
  messages?: MessageTarget;
  /**
   * Receives the thumbnails the runtime captures of the loaded document, with the input it shows
   * and the capture target (see `FrameHost.setCaptureTarget`) the request was made for; without it
   * none are asked for. The image is a validated bitmap data URL: show it only as an image.
   */
  onThumbnail?: (image: string, input: FrameDocumentInput, target: Target) => void;
  reloadDelayMs?: number;
  createFrameId?: () => string;
  /** Schedules a callback for the next animation frame; returns a canceller. */
  requestFrame?: (callback: () => void) => () => void;
};

export type FrameHost<Target extends CaptureTarget = CaptureTarget> = {
  /**
   * Shows `input` of the document `documentId` (its page source): the first call loads, later
   * ones hot-swap sheets or schedule a reload.
   */
  update: (input: FrameDocumentInput, documentId?: string) => void;
  /**
   * What thumbnails are captured for (null: none). Every new target (compared by identity, e.g.
   * another page, viewport or size) drops the answers to earlier requests and asks again, once
   * the iframe shows the target's document.
   */
  setCaptureTarget: (target: Target | null) => void;
  getState: () => FrameHostState;
  subscribe: (listener: () => void) => () => void;
  /** Stops listening and cancels a pending reload; the iframe is left as it is. */
  dispose: () => void;
};

const INITIAL_STATE: FrameHostState = { height: null, capped: false, errors: [], suppressed: 0 };

type Sheets = Record<string, string>;

const sheetsOf = (source: PageSource): Sheets => ({
  [SHEET_IDS.page]: source.css,
  [SHEET_IDS.managed]: source.managedCss,
});

/** What a reload is needed for: everything except the hot-swappable sheets. */
const documentKey = ({ source, meta }: FrameDocumentInput) =>
  JSON.stringify([source.html, source.js, meta ?? null]);

const randomFrameId = () => crypto.randomUUID();

const FALLBACK_FRAME_MS = 16;

const defaultRequestFrame = (callback: () => void): (() => void) => {
  if (typeof requestAnimationFrame === "function") {
    const handle = requestAnimationFrame(callback);
    return () => {
      cancelAnimationFrame(handle);
    };
  }
  const timer = setTimeout(callback, FALLBACK_FRAME_MS);
  return () => {
    clearTimeout(timer);
  };
};

/**
 * Owns one frame's document and message channel (03 · Rendering, M1-19 protocol).
 *
 * - The iframe is sandboxed with `FRAME_SANDBOX` and loaded through `srcdoc`.
 * - Every `ready` from the iframe window starts a new channel: a fresh frame id is sent in `init`,
 *   so messages of an earlier document (or an earlier load of the same one) no longer match.
 * - `css` and `managedCss` changes are sent as `replaceSheet`, never reloading; other changes
 *   recompose and reload once, `reloadDelayMs` after the last one.
 * - Frame messages are untrusted data about this frame: sizes are capped, errors are bounded, and
 *   `size` messages are coalesced to one applied update per animation frame.
 * - With `onThumbnail` and a capture target, a thumbnail is asked for after every load, sheet swap
 *   and target change, at most once per `CAPTURE_MIN_INTERVAL_MS`. Each request is bound to the
 *   target and input it was made for; only an answer to the latest one is passed on, once, and
 *   not while a reload is pending or after the target changed. Nothing is asked for while the
 *   iframe shows another document than the target's (e.g. a page switch whose source has not
 *   synced yet).
 * - A `ready` the host did not cause is handled at most once per `HANDSHAKE_MIN_INTERVAL_MS`.
 */
export function createFrameHost<Target extends CaptureTarget = CaptureTarget>({
  iframe,
  compose,
  messages = window,
  onThumbnail,
  reloadDelayMs = RELOAD_DEBOUNCE_MS,
  createFrameId = randomFrameId,
  requestFrame = defaultRequestFrame,
}: FrameHostOptions<Target>): FrameHost<Target> {
  iframe.setAttribute("sandbox", FRAME_SANDBOX);
  iframe.setAttribute("referrerpolicy", FRAME_REFERRER_POLICY);

  let state = INITIAL_STATE;
  const listeners = new Set<() => void>();
  let frameId: string | null = null;
  let latest: FrameDocumentInput | null = null;
  let latestDocumentId = "";
  let loadedKey: string | null = null;
  /** The document the iframe shows (loaded, plus the sheets swapped in since). */
  let shownDocumentId: string | null = null;
  /** Sheets as written in the loaded `srcdoc`, and as they should be now. */
  let composedSheets: Sheets = {};
  let wantedSheets: Sheets = {};
  let reloadTimer: ReturnType<typeof setTimeout> | null = null;
  let disposed = false;
  /** Latest unapplied `size` height and the pending frame callback that applies it. */
  let pendingHeight: number | null = null;
  let cancelSizeFrame: (() => void) | null = null;

  const dropPendingSize = () => {
    pendingHeight = null;
    cancelSizeFrame?.();
    cancelSizeFrame = null;
  };

  const setState = (next: FrameHostState) => {
    state = next;
    for (const listener of [...listeners]) listener();
  };

  const sendSheet = (id: string, css: string) => {
    const target = iframe.contentWindow;
    if (frameId === null || !target) return;
    postToFrame(target, hostMessage(frameId, { type: "replaceSheet", id, css }));
  };

  /** The latest capture request, until answered; answers to anything else are dropped. */
  let pendingCapture: { seq: number; target: Target; input: FrameDocumentInput } | null = null;
  let captureTarget: Target | null = null;
  let captureSeq = 0;
  let lastCaptureAt = -Infinity;
  let captureTimer: ReturnType<typeof setTimeout> | null = null;
  /** Whether the next `ready` answers a load of ours, and when an unasked one was last handled. */
  let awaitingReady = false;
  let lastUnaskedReadyAt = -Infinity;
  let readyTimer: ReturnType<typeof setTimeout> | null = null;

  const load = (input: FrameDocumentInput) => {
    dropPendingSize();
    frameId = null;
    pendingCapture = null;
    awaitingReady = true;
    loadedKey = documentKey(input);
    shownDocumentId = latestDocumentId;
    composedSheets = sheetsOf(input.source);
    wantedSheets = composedSheets;
    if (state.errors.length > 0 || state.suppressed > 0) {
      setState({ ...state, errors: [], suppressed: 0 });
    }
    iframe.srcdoc = compose(input);
  };

  const applySize = () => {
    cancelSizeFrame = null;
    const raw = pendingHeight;
    pendingHeight = null;
    if (raw === null || disposed) return;
    const height = Math.min(raw, MAX_AUTO_HEIGHT);
    const capped = raw > MAX_AUTO_HEIGHT;
    if (height !== state.height || capped !== state.capped) {
      setState({ ...state, height, capped });
    }
  };

  /** Asks for a thumbnail of what the frame shows now; earlier requests are void from here on. */
  const requestCapture = () => {
    pendingCapture = null;
    const target = iframe.contentWindow;
    if (!onThumbnail || captureTarget === null || frameId === null || !target || !latest) return;
    if (reloadTimer !== null || captureTimer !== null) return;
    if (captureTarget.documentId !== shownDocumentId) return;
    const wait = lastCaptureAt + CAPTURE_MIN_INTERVAL_MS - Date.now();
    if (wait > 0) {
      captureTimer = setTimeout(() => {
        captureTimer = null;
        if (!disposed) requestCapture();
      }, wait);
      return;
    }
    lastCaptureAt = Date.now();
    captureSeq += 1;
    pendingCapture = { seq: captureSeq, target: captureTarget, input: latest };
    postToFrame(target, hostMessage(frameId, { type: "capture", seq: captureSeq }));
  };

  const onThumbnailMessage = (seq: number, image: string) => {
    const request = pendingCapture;
    if (request?.seq !== seq) return;
    // Consumed first: a repeated answer finds nothing to match.
    pendingCapture = null;
    if (
      reloadTimer !== null ||
      request.target !== captureTarget ||
      request.target.documentId !== shownDocumentId
    ) {
      return;
    }
    onThumbnail?.(image, request.input, request.target);
  };

  /** Handles `ready` now, or later when the page keeps reloading itself. */
  const onReadyMessage = () => {
    if (awaitingReady) {
      awaitingReady = false;
      onReady();
      return;
    }
    if (readyTimer !== null) return;
    const wait = lastUnaskedReadyAt + HANDSHAKE_MIN_INTERVAL_MS - Date.now();
    if (wait <= 0) {
      lastUnaskedReadyAt = Date.now();
      onReady();
      return;
    }
    readyTimer = setTimeout(() => {
      readyTimer = null;
      if (disposed) return;
      lastUnaskedReadyAt = Date.now();
      onReady();
    }, wait);
  };

  const onReady = () => {
    dropPendingSize();
    frameId = createFrameId();
    const target = iframe.contentWindow;
    if (!target) return;
    postToFrame(target, hostMessage(frameId, { type: "init" }));
    // Sheets edited between composing the document and its runtime starting.
    for (const [id, css] of Object.entries(wantedSheets)) {
      if (composedSheets[id] !== css) sendSheet(id, css);
    }
    requestCapture();
    if (state.errors.length > 0 || state.suppressed > 0) {
      setState({ ...state, errors: [], suppressed: 0 });
    }
  };

  const onFrameMessage = (message: FrameMessage) => {
    switch (message.type) {
      case "ready":
        onReadyMessage();
        return;
      case "thumbnail":
        onThumbnailMessage(message.seq, message.image);
        return;
      case "size":
        pendingHeight = message.height;
        cancelSizeFrame ??= requestFrame(applySize);
        return;
      case "error": {
        if (state.errors.length >= MAX_FRAME_ERRORS) {
          setState({ ...state, suppressed: state.suppressed + 1 });
          return;
        }
        const error: FrameError = { kind: message.kind, message: message.message };
        if (message.source !== undefined) error.source = message.source;
        if (message.line !== undefined) error.line = message.line;
        setState({ ...state, errors: [...state.errors, error] });
        return;
      }
      case "errorsSuppressed":
        setState({ ...state, suppressed: state.suppressed + message.count });
        return;
      default:
        return;
    }
  };

  const onMessage = (event: MessageEvent) => {
    const message = readFrameMessage(event, {
      source: iframe.contentWindow,
      frameId: frameId ?? "",
    });
    if (message) onFrameMessage(message);
  };
  messages.addEventListener("message", onMessage);

  return {
    update(input, documentId = "") {
      if (disposed) return;
      latest = input;
      latestDocumentId = documentId;
      if (loadedKey === null) {
        load(input);
        return;
      }
      let swapped = false;
      for (const [id, css] of Object.entries(sheetsOf(input.source))) {
        if (wantedSheets[id] === css) continue;
        wantedSheets = { ...wantedSheets, [id]: css };
        sendSheet(id, css);
        swapped = true;
      }
      if (documentKey(input) === loadedKey) {
        // Back to the loaded document (or never left it): no reload, a new look at most. The
        // markup is the same, so with its sheets swapped in it now shows `documentId`.
        const cancelled = reloadTimer !== null;
        if (reloadTimer !== null) clearTimeout(reloadTimer);
        reloadTimer = null;
        const switched = shownDocumentId !== documentId;
        shownDocumentId = documentId;
        if (swapped || cancelled || switched) requestCapture();
        return;
      }
      if (reloadTimer !== null) clearTimeout(reloadTimer);
      // The document shown no longer matches `latest`: the reload asks again.
      pendingCapture = null;
      reloadTimer = setTimeout(() => {
        reloadTimer = null;
        if (latest && !disposed) load(latest);
      }, reloadDelayMs);
    },
    setCaptureTarget(target) {
      if (disposed || target === captureTarget) return;
      captureTarget = target;
      requestCapture();
    },
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose() {
      disposed = true;
      dropPendingSize();
      if (reloadTimer !== null) clearTimeout(reloadTimer);
      reloadTimer = null;
      if (captureTimer !== null) clearTimeout(captureTimer);
      captureTimer = null;
      if (readyTimer !== null) clearTimeout(readyTimer);
      readyTimer = null;
      pendingCapture = null;
      listeners.clear();
      messages.removeEventListener("message", onMessage);
    },
  };
}
