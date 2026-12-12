/**
 * Thumbnails of the frame document (03 · Rendering). The viewport is cloned into an SVG
 * `<foreignObject>`, which the browser draws as an image without running scripts or loading
 * anything, then rasterized to a small bitmap; only the bitmap leaves the frame. Images, canvases
 * and videos are inlined as data URLs first, since an SVG image cannot load them: pixels of
 * another origin are readable only with open CORS (the render origin), the rest is left out.
 * Resources referenced from CSS (`url()`, web fonts) are not loaded either.
 *
 * The work is bounded before anything is allocated (`CaptureLimits`): a document over a limit, or
 * a capture running past its deadline, produces no thumbnail.
 */
import {
  MAX_THUMBNAIL_HEIGHT,
  MAX_THUMBNAIL_LENGTH,
  MAX_THUMBNAIL_PIXELS,
  MAX_THUMBNAIL_WIDTH,
  type FrameMessageBody,
} from "./messages";

/** The document must stay unchanged this long before it is captured... */
export const CAPTURE_QUIET_MS = 500;
/** ...unless it keeps changing: then it is captured this long after the request anyway. */
export const CAPTURE_MAX_WAIT_MS = 3000;
const QUALITY = 0.85;

export interface CaptureLimits {
  /** Elements in the document; larger documents are not captured. */
  maxNodes: number;
  /** Viewport area in CSS pixels; larger viewports are not captured. */
  maxArea: number;
  /** Images, canvases and videos inlined; the rest are left out. */
  maxMedia: number;
  /** Intrinsic pixels of one image, canvas or video; larger media are left out, never decoded. */
  maxMediaPixels: number;
  /** Total length of the inlined media data URLs; media past it are left out. */
  maxMediaLength: number;
  /** Size of one image fetched again through CORS. */
  maxFetchBytes: number;
  /** Image fetches running at once. */
  fetchConcurrency: number;
  /**
   * Length of the markup of the copy: estimated from the document before anything is copied, and
   * checked again on the serialized SVG; longer documents are not captured.
   */
  maxSvgLength: number;
  /** A capture still running after this long is abandoned. */
  timeoutMs: number;
}

export const CAPTURE_LIMITS: CaptureLimits = {
  maxNodes: 10_000,
  maxArea: 4096 * 8192,
  maxMedia: 64,
  maxMediaPixels: 4096 * 4096,
  maxMediaLength: 4_000_000,
  maxFetchBytes: 8_000_000,
  fetchConcurrency: 4,
  maxSvgLength: 16_000_000,
  timeoutMs: 5000,
};

/** Elements that would run, load or show anything else when the copy is drawn as an image. */
const DROPPED = "script,noscript,iframe,object,embed,base,link,source";
/** Elements whose state lives outside their attributes. */
const STATEFUL = "input,textarea,select,img,canvas,video";

type Fetch = typeof fetch;
type Media = HTMLImageElement | HTMLCanvasElement | HTMLVideoElement;

// Tag names rather than `instanceof`, which fails across windows (realms).
const isImage = (element: Element): element is HTMLImageElement => element.localName === "img";
const isMedia = (element: Element): element is Media =>
  isImage(element) || element.localName === "canvas" || element.localName === "video";

/** Runs at most `max` tasks at once; the others wait their turn. */
export function createLimiter(max: number): <T>(task: () => Promise<T>) => Promise<T> {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async (task) => {
    if (running >= max) await new Promise<void>((resolve) => waiting.push(resolve));
    running += 1;
    try {
      return await task();
    } finally {
      running -= 1;
      waiting.shift()?.();
    }
  };
}

/** Resolves to null once `signal` aborts, whatever `promise` does. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T | null> {
  if (signal.aborted) return Promise.resolve(null);
  return new Promise((resolve) => {
    const abort = () => {
      resolve(null);
    };
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      () => {
        signal.removeEventListener("abort", abort);
        resolve(null);
      },
    );
  });
}

/**
 * An image fetched again through CORS, without credentials: null when it fails, is aborted or is
 * larger than `maxBytes`.
 */
export async function fetchImage(
  fetcher: Fetch,
  url: string,
  maxBytes: number,
  signal: AbortSignal,
): Promise<Blob | null> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  const stop = () => {
    reader?.cancel().catch(() => undefined);
  };
  try {
    const response = await fetcher(url, { credentials: "omit", signal });
    const declared = Number(response.headers.get("content-length") ?? 0);
    if (!response.ok || declared > maxBytes || !response.body || signal.aborted) {
      await response.body?.cancel();
      return null;
    }
    // Read chunk by chunk: an undeclared or lying length is cut off at `maxBytes`.
    reader = response.body.getReader();
    signal.addEventListener("abort", stop, { once: true });
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done || signal.aborted) break;
      size += value.byteLength;
      if (size > maxBytes) {
        stop();
        return null;
      }
      chunks.push(value);
    }
    if (signal.aborted) return null;
    return new Blob(chunks as BlobPart[], { type: response.headers.get("content-type") ?? "" });
  } catch {
    stop();
    return null;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/** Draws `source` into a new canvas and reads it back; null when its pixels are not readable. */
export function toDataUrl(
  doc: Document,
  source: CanvasImageSource,
  width: number,
  height: number,
): string | null {
  const canvas = doc.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext("2d");
  if (!context) return null;
  try {
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/webp", QUALITY);
  } catch {
    // A tainted canvas (pixels of another origin without CORS) cannot be read back.
    return null;
  }
}

/** What one capture may still spend on media. */
interface MediaBudget {
  limits: CaptureLimits;
  fetcher: Fetch;
  limit: <T>(task: () => Promise<T>) => Promise<T>;
  signal: AbortSignal;
  length: number;
}

/** Pixels of the media at its own resolution (what decoding it would allocate). */
function intrinsicPixels(media: Media): number {
  if (isImage(media)) return media.naturalWidth * media.naturalHeight;
  if (media.localName === "canvas") {
    const canvas = media as HTMLCanvasElement;
    return canvas.width * canvas.height;
  }
  const video = media as HTMLVideoElement;
  return video.videoWidth * video.videoHeight;
}

/**
 * Whether the document fits the node and markup limits, counted by walking it without copying
 * anything: nodes, text, attributes and the values of form fields (which the copy keeps).
 */
function fitsLimits(doc: Document, limits: CaptureLimits): boolean {
  const walker = doc.createTreeWalker(doc.documentElement, 0xffffffff);
  let nodes = 0;
  let length = 0;
  for (let node: Node | null = walker.currentNode; node; node = walker.nextNode()) {
    nodes += 1;
    if (node.nodeType === 1) {
      const element = node as Element;
      length += 2 * element.localName.length + 5;
      const { attributes } = element;
      for (let index = 0; index < attributes.length; index += 1) {
        const attribute = attributes[index];
        if (attribute) length += attribute.name.length + attribute.value.length + 4;
      }
      if (element.localName === "input" || element.localName === "textarea") {
        length += (element as HTMLInputElement).value.length;
      }
    } else {
      length += node.nodeValue?.length ?? 0;
    }
    if (nodes > limits.maxNodes || length > limits.maxSvgLength) return false;
  }
  return true;
}

/** Replaces the copy of an image, canvas or video with an `<img>` of its current pixels. */
async function inlinePixels(
  doc: Document,
  budget: MediaBudget,
  original: Media,
  copy: Element,
): Promise<void> {
  const { width, height } = original.getBoundingClientRect();
  if (!width || !height) return;
  if (isImage(original) && !(original.complete && original.naturalWidth)) {
    return;
  }
  // Media too large to decode are left out before any pixel is touched.
  if (intrinsicPixels(original) > budget.limits.maxMediaPixels) return;
  const scale = Math.min(1, MAX_THUMBNAIL_WIDTH / Math.max(width, height));
  const drawWidth = Math.max(1, Math.round(width * scale));
  const drawHeight = Math.max(1, Math.round(height * scale));
  let url = toDataUrl(doc, original, drawWidth, drawHeight);
  if (url === null && isImage(original) && original.currentSrc) {
    const { fetcher, limits, signal } = budget;
    const blob = await budget.limit(() =>
      fetchImage(fetcher, original.currentSrc, limits.maxFetchBytes, signal),
    );
    // Decoded straight to the size drawn, not to its intrinsic size.
    const decoding =
      blob &&
      createImageBitmap(blob, {
        resizeWidth: drawWidth,
        resizeHeight: drawHeight,
        resizeQuality: "medium",
      });
    const bitmap = decoding && (await untilAborted(decoding, signal));
    url = bitmap ? toDataUrl(doc, bitmap, drawWidth, drawHeight) : null;
    bitmap?.close();
  }
  if (url === null || budget.signal.aborted) return;
  if (budget.length + url.length > budget.limits.maxMediaLength) return;
  budget.length += url.length;
  const image = doc.createElement("img");
  for (const { name, value } of Array.from(copy.attributes)) image.setAttribute(name, value);
  image.removeAttribute("srcset");
  image.src = url;
  image.style.width = `${width}px`;
  image.style.height = `${height}px`;
  copy.replaceWith(image);
}

/** Copies what the user typed or picked into attributes, which the clone keeps. */
function copyFormState(original: Element, copy: Element): void {
  if (original.localName === "input") {
    const input = original as HTMLInputElement;
    copy.setAttribute("value", input.type === "password" ? "" : input.value);
    copy.toggleAttribute("checked", input.checked);
  } else if (original.localName === "textarea") {
    copy.textContent = (original as HTMLTextAreaElement).value;
  } else if (original.localName === "select") {
    const { options } = original as HTMLSelectElement;
    copy.querySelectorAll("option").forEach((option, index) => {
      option.toggleAttribute("selected", options[index]?.selected ?? false);
    });
  }
}

/** First background color of `<html>` or `<body>`, which a browser paints over the viewport. */
function canvasColor(win: Window, doc: Document): string | null {
  for (const element of [doc.documentElement, doc.body]) {
    const color = win.getComputedStyle(element).backgroundColor;
    if (color && color !== "transparent" && color !== "rgba(0, 0, 0, 0)") return color;
  }
  return null;
}

/** Draws an SVG data URL into a bitmap scaled to fit the thumbnail limits. */
async function rasterize(
  doc: Document,
  url: string,
  width: number,
  height: number,
  signal: AbortSignal,
): Promise<string | null> {
  const image = doc.createElement("img");
  image.src = url;
  if (
    (await untilAborted(
      image.decode().then(() => true),
      signal,
    )) === null
  )
    return null;
  const scale = Math.min(
    1,
    MAX_THUMBNAIL_WIDTH / width,
    MAX_THUMBNAIL_HEIGHT / height,
    Math.sqrt(MAX_THUMBNAIL_PIXELS / (width * height)),
  );
  return toDataUrl(doc, image, Math.floor(width * scale), Math.floor(height * scale));
}

/**
 * A bitmap data URL of the document viewport, or null when it cannot be captured within `limits`
 * (checked before the work they bound) or `signal` aborts.
 */
export async function captureDocument(
  win: Window,
  fetcher: Fetch,
  signal: AbortSignal,
  limits: CaptureLimits = CAPTURE_LIMITS,
): Promise<string | null> {
  const doc = win.document;
  const width = win.innerWidth;
  const height = win.innerHeight;
  if (!doc.body || !width || !height || width * height > limits.maxArea) return null;
  if (!fitsLimits(doc, limits)) return null;

  const root = doc.documentElement.cloneNode(true) as Element;
  // Pair originals and copies before anything is removed, so the indexes match.
  const originals = doc.documentElement.querySelectorAll(STATEFUL);
  const copies = root.querySelectorAll(STATEFUL);
  const budget: MediaBudget = {
    limits,
    fetcher,
    limit: createLimiter(limits.fetchConcurrency),
    signal,
    length: 0,
  };
  const pending: Promise<void>[] = [];
  originals.forEach((original, index) => {
    const copy = copies[index];
    if (!copy) return;
    if (isMedia(original)) {
      if (pending.length < limits.maxMedia) {
        pending.push(inlinePixels(doc, budget, original, copy));
      }
    } else {
      copyFormState(original, copy);
    }
  });
  await untilAborted(Promise.all(pending), signal);
  if (signal.aborted) return null;
  for (const element of Array.from(root.querySelectorAll(DROPPED))) element.remove();
  // Adopted sheets, such as the rules `forceState` adds, are not in the DOM: copy them in, last.
  const adopted = doc.createElement("style");
  for (const sheet of doc.adoptedStyleSheets) {
    try {
      for (const rule of Array.from(sheet.cssRules)) adopted.append(rule.cssText, "\n");
    } catch {
      // An unreadable sheet only leaves its rules out.
    }
  }
  root.append(adopted);

  const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  const color = canvasColor(win, doc);
  if (color) {
    const backdrop = doc.createElementNS(svg.namespaceURI, "rect");
    backdrop.setAttribute("width", "100%");
    backdrop.setAttribute("height", "100%");
    backdrop.setAttribute("fill", color);
    svg.append(backdrop);
  }
  const content = doc.createElementNS(svg.namespaceURI, "foreignObject");
  content.setAttribute("width", "100%");
  content.setAttribute("height", "100%");
  content.append(root);
  svg.append(content);
  const markup = new XMLSerializer().serializeToString(svg);
  if (markup.length > limits.maxSvgLength) return null;
  const vector = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(markup);
  // Only the bitmap is sent: the SVG holds a copy of the DOM, hidden fields included.
  const image = await rasterize(doc, vector, width, height, signal);
  return image !== null && image.length <= MAX_THUMBNAIL_LENGTH && !signal.aborted ? image : null;
}

export interface Capture {
  /** Captures once the document is idle and posts the image as `thumbnail` with `seq`. */
  request(seq: number): void;
  /** The layout may have changed: a pending capture waits for the document to settle again. */
  changed(): void;
}

/**
 * Answers `capture` requests, one capture in flight at a time: a request arriving meanwhile is
 * captured after it, and only the latest request is answered.
 */
export function createCapture(
  win: Window,
  post: (body: FrameMessageBody) => void,
  limits: CaptureLimits = CAPTURE_LIMITS,
  capture: typeof captureDocument = captureDocument,
): Capture {
  // Taken before page scripts run, which may replace `fetch`.
  const fetcher = win.fetch.bind(win);
  let seq: number | null = null;
  let busy = false;
  let quietTimer = 0;
  let deadlineTimer = 0;

  const waitForQuiet = (): void => {
    win.clearTimeout(quietTimer);
    quietTimer = win.setTimeout(run, CAPTURE_QUIET_MS);
  };

  function run(): void {
    if (seq === null || busy) return;
    if (win.document.readyState === "loading") {
      waitForQuiet();
      return;
    }
    const current = seq;
    seq = null;
    win.clearTimeout(quietTimer);
    win.clearTimeout(deadlineTimer);
    busy = true;
    const controller = new AbortController();
    const timeout = win.setTimeout(() => {
      controller.abort();
    }, limits.timeoutMs);
    // A failed capture only means no thumbnail: it is not an error of the page.
    capture(win, fetcher, controller.signal, limits)
      .then(
        (image) => {
          if (image !== null) post({ type: "thumbnail", seq: current, image });
        },
        () => undefined,
      )
      .finally(() => {
        win.clearTimeout(timeout);
        controller.abort();
        busy = false;
        // A request that arrived meanwhile gets its own wait.
        if (seq !== null) {
          deadlineTimer = win.setTimeout(run, CAPTURE_MAX_WAIT_MS);
          waitForQuiet();
        }
      });
  }

  return {
    request(next) {
      if (seq === null) deadlineTimer = win.setTimeout(run, CAPTURE_MAX_WAIT_MS);
      seq = next;
      waitForQuiet();
    },
    changed() {
      if (seq !== null) waitForQuiet();
    },
  };
}
