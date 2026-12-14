import { rewriteCssAssets, type AssetResolver } from "@virta/render/assets";
import {
  isShellReady,
  SHELL_CHANNEL,
  SHELL_DOCUMENT,
  type ShellDocument,
} from "@virta/render/frame-shell";
import { SHEET_IDS, type FrameSnapshot } from "@virta/render/parts";
import {
  hostMessage,
  postToFrame,
  MAX_RECORDING_BYTES,
  readFrameMessage,
  RecordedAction,
  type DownloadMessage,
  type ElementInfo,
  type FrameErrorKind,
  type FrameMessage,
  type FrameMode,
  type PrototypeBinding,
  type SmartElement,
  type SnapshotRepair,
  type VidRect,
} from "@virta/runtime/protocol";
import { recordingSize } from "@virta/snapshot/editing";
import { classChanges } from "../../features/tailwind/class-changes";
import type { FrameComponentDefinition } from "@virta/render/components";
import type { FrameImport, ImportOriginRule } from "@virta/render/imports";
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

/** Further downloads from the same frame within this interval are dropped, even across reloads. */
const DOWNLOAD_MIN_INTERVAL_MS = 1000;

/**
 * A `ready` the host did not cause (the page navigated or reloaded itself, or page script posted
 * it) is handled at most this often; later ones wait their turn.
 */
export const HANDSHAKE_MIN_INTERVAL_MS = 1000;

/** Errors kept per document; later ones only increase the suppressed count. */
export const MAX_FRAME_ERRORS = 50;

/**
 * After an extra `load` event of the iframe (see `createFrameHost`), the `ready` of the document
 * it brought must arrive within this time; otherwise the page navigated away from its document.
 */
export const NAVIGATION_CHECK_MS = 2000;

/**
 * A `ready` delivered this long after the first `load` of a document still belongs to it (the
 * runtime posts it while the document parses, but delivery may trail the `load` event).
 */
const LATE_READY_MS = 250;

/** An element info request still unanswered after this is given up and asked again. */
export const INSPECT_TIMEOUT_MS = 2000;

/** Layout changes ask for the inspected element at most once per this interval. */
export const INSPECT_THROTTLE_MS = 250;

/** Everything a frame document is composed from. */
export type FrameDocumentInput = {
  source: PageSource;
  meta?: Page["meta"];
  allowFrames?: boolean;
  /** Values for the placeholders of a template page; null or absent leaves them as written. */
  dataset?: Readonly<Record<string, unknown>> | null;
  /** The snapshot the runtime replays after every load; none for no replay (05 · Execution). */
  snapshot?: FrameSnapshot;
  /** Components available to the page (`useComponentDefs`); a change reloads the document. */
  components?: readonly FrameComponentDefinition[];
  /**
   * Resolves the `asset://` references of the page (markup, sheets, meta) to signed URLs while
   * composing and swapping sheets; the source text itself never changes.
   */
  resolveAsset?: AssetResolver;
  /**
   * Identifies what `resolveAsset` answers for the references of the document (markup, meta,
   * components); a change reloads. References only in the page sheets are left out: their
   * answers reach the frame with the swapped sheets.
   */
  assets?: string;
  /**
   * The project's token sheet (variables and styles, `useTokenSheet`); swapped in without a
   * reload when it changes.
   */
  iconRefs?: Readonly<Record<string, string>>;
  tokensCss?: string;
  tailwindCss?: string;
  /**
   * Token attributes of `<html>` (`data-mode-*`, flags; `htmlAttributes` of `@virta/tokens`);
   * set by the runtime without a reload when they change.
   */
  htmlAttributes?: Readonly<Record<string, string>>;
  /**
   * The project's pinned CSS and ESM imports (`useFrameImports`), loaded in the frame only, from
   * the URLs `resolveAsset` gives their assets; a change reloads the document.
   */
  imports?: readonly FrameImport[];
  /**
   * The workspace allowlist rules of the origins the imports declare: only they widen the frame's
   * CSP (styles, fonts, images, media; connect when allowed); a change reloads the document.
   */
  importAllowlist?: readonly ImportOriginRule[];
};

/** How the replay of the loaded document's snapshot ended, as the runtime reported it. */
export type FrameSnapshotResult = {
  /** The snapshot replayed: the one of the input the document was loaded from. */
  snapshot: FrameSnapshot;
  /** Targets found through a fallback on an element with its own vid (`Snapshot.repair`). */
  repairs: readonly SnapshotRepair[];
  /**
   * Where the replay stopped, the page keeping the state reached before; absent when it ran to
   * its end. `actionIndex` is null when it failed outside any action.
   */
  failure?: { actionIndex: number | null; reason: string };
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
  /**
   * The page navigated away from its document (blocked by the editor's CSP or not) and the host
   * loaded the document again; cleared by the next edit that reloads it.
   */
  navigated: boolean;
  /** The rect map of the document, kept current in edit mode or while tracked; null otherwise. */
  rects: VidRectMap | null;
  scrollX?: number;
  scrollY?: number;
  /** Outcome of the snapshot replay of the loaded document; absent or null until reported. */
  snapshot?: FrameSnapshotResult | null;
  /**
   * The rendered state of the element `inspect` asked for, kept current; absent or null until the
   * runtime answered for the current target.
   */
  inspected?: InspectedElement | null;
  /**
   * The recording of a document composed with `snapshot.record` (05 · Recorder): the actions the
   * runtime streamed since its replay ended, valid ones only; absent or null until it started.
   */
  recording?: FrameRecording | null;
};

/** User interactions recorded in the frame, as snapshot actions. */
export type FrameRecording = {
  /** Still recording; false once `stopRecording` was answered (the last scroll positions in). */
  active: boolean;
  /**
   * The recording hit its limits (`MAX_RECORDED_*`, `MAX_RECORDING_BYTES`): the interactions after
   * the last action were not recorded.
   */
  truncated: boolean;
  actions: readonly RecordedAction[];
};

/**
 * What to keep inspected: the element carrying `vid`, the computed properties to read and, while
 * the Inspect tab shows it, the custom properties its rules use (`tokens`).
 */
export type InspectTarget = { vid: string; properties: readonly string[]; tokens?: boolean };

/** The runtime's answer for an inspected vid; `info` is null when no element carries it. */
export type InspectedElement = { vid: string; info: ElementInfo | null };

/** The element selected inside a frame in edit mode, as the runtime reported it. */
export type SelectedElement = {
  menu?: Extract<FrameMessage, { type: "elementSelected" }>["menu"];
  /** Null for an element that is not in the page source (created by page script). */
  vid: string | null;
  /** Border box relative to the frame document, in CSS pixels. */
  rect: VidRect;
  tag: string;
};

export type CommentPick = (point: {
  x: number;
  y: number;
}) => Promise<{ vid: string; rect: VidRect } | null>;
/** Rects of the `[data-vid]` elements of the frame document, by vid (see `RectsMessage`). */
export type VidRectMap = Readonly<Record<string, readonly VidRect[]>>;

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
  /** Render origin shell for pages that allow nested frames. Otherwise use `srcdoc`. */
  shellUrl?: string | null;
  /** Builds the page document (`composeFrameDocument` in the editor). */
  compose: (input: FrameDocumentInput) => string;
  /** Where frame messages arrive: the editor window. */
  messages?: MessageTarget;
  /**
   * Receives the thumbnails the runtime captures of the loaded document, with the input it shows
   * and the capture target (see `FrameHost.setCaptureTarget`) the request was made for; without it
   * none are asked for. The image is a validated bitmap data URL: show it only as an image.
   */
  onThumbnail?: (image: string, input: FrameDocumentInput, target: Target) => void;
  /** An element was clicked (or picked with `selectAt`) in edit mode. */
  onElementSelected?: (element: SelectedElement) => void;
  onPrototypeEvent?: (
    event: Extract<
      FrameMessage,
      {
        type:
          | "flow:miss"
          | "flow:ready"
          | "flow:key"
          | "flow:trigger"
          | "flow:end"
          | "flow:linkWarning";
      }
    >,
  ) => void;
  /** Escape was pressed inside the frame while it had the keys (interaction or edit mode). */
  onEscape?: () => void;
  reloadDelayMs?: number;
  navigationCheckMs?: number;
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
   * Drops a scheduled reload, for input known to be incomplete (components still loading); the
   * next `update` schedules it again.
   */
  cancelReload: () => void;
  /**
   * What thumbnails are captured for (null: none). Every new target (compared by identity, e.g.
   * another page, viewport or size) drops the answers to earlier requests and asks again, once
   * the iframe shows the target's document.
   */
  setCaptureTarget: (target: Target | null) => void;
  /** Collect visible elements for the viewer. An empty answer requests a dissolve. */
  collectSmart: () => Promise<SmartElement[]>;
  setPrototype: (flows: PrototypeBinding[] | null) => void;
  /**
   * How the frame is used (03 · Frame modes); kept across reloads. Edit mode keeps the rect map in
   * the state current.
   */
  setMode: (mode: FrameMode) => void;
  /** Keeps the rect map current in every mode (prototype arrows), not only in edit mode. */
  setTrackRects: (track: boolean | "all") => void;
  /** In edit mode, selects the element at a viewport point (CSS pixels), once the runtime runs. */
  commentAt: CommentPick;
  selectAt: (point: { x: number; y: number }) => void;
  /**
   * Ends the recording of the loaded document: the runtime adds the final scroll positions and
   * `state.recording` becomes inactive. Leaving recording mode is a reload without `record`.
   */
  stopRecording: () => void;
  /**
   * Keeps `state.inspected` current for `target` (null stops and clears it): the runtime is asked
   * now, after every load, sheet swap and, while rects are kept current, layout change (at most
   * once per `INSPECT_THROTTLE_MS`). At most one request is in flight; changes meanwhile ask once
   * more when it is answered, and a request unanswered after `INSPECT_TIMEOUT_MS` is asked again.
   * An answer equal to the current one changes nothing. Targets are compared by identity.
   */
  inspect: (target: InspectTarget | null) => void;
  getState: () => FrameHostState;
  subscribe: (listener: () => void) => () => void;
  /** Stops listening and cancels a pending reload; the iframe is left as it is. */
  dispose: () => void;
};

const INITIAL_STATE: FrameHostState = {
  height: null,
  capped: false,
  errors: [],
  suppressed: 0,
  navigated: false,
  rects: null,
};

type Sheets = Record<string, string>;

const sheetsOf = ({ source, resolveAsset, tokensCss, tailwindCss }: FrameDocumentInput): Sheets => {
  const css = (text: string) => (resolveAsset ? rewriteCssAssets(text, resolveAsset) : text);
  return {
    ...(tailwindCss === undefined ? {} : { [SHEET_IDS.tailwind]: css(tailwindCss) }),
    ...(tokensCss === undefined ? {} : { [SHEET_IDS.tokens]: css(tokensCss) }),
    [SHEET_IDS.page]: css(source.css),
    [SHEET_IDS.managed]: css(source.managedCss),
  };
};

/** The `<html>` token attributes of an input, comparable as a string. */
const attributesOf = ({ htmlAttributes }: FrameDocumentInput): string =>
  JSON.stringify(
    Object.entries(htmlAttributes ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );

/** What a reload is needed for: everything except the hot-swappable sheets. */
const documentKey = ({
  source,
  meta,
  allowFrames,
  dataset,
  snapshot,
  components,
  assets,
  iconRefs,
  imports,
  importAllowlist,
}: FrameDocumentInput) =>
  JSON.stringify([
    source.html,
    source.js,
    meta ?? null,
    allowFrames === true,
    dataset ?? null,
    snapshot ?? null,
    ...(components?.length ? [components] : []),
    ...(iconRefs && Object.keys(iconRefs).length ? [["icons", iconRefs]] : []),
    ...(assets ? [["assets", assets]] : []),
    ...(imports?.length ? [["imports", imports]] : []),
    ...(importAllowlist?.length ? [["importAllowlist", importAllowlist]] : []),
  ]);

const randomFrameId = () => crypto.randomUUID();

/** Save the frame's bytes under a single file name in the host document. */
function saveDownload({ name, mime, data }: DownloadMessage): void {
  const link = document.createElement("a");
  const filename = name.replace(/[\p{Cc}/\\]/gu, "").trim();
  link.download = filename.slice(0, 200) || "download";
  const url = URL.createObjectURL(new Blob([data], { type: mime || "application/octet-stream" }));
  link.href = url;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
}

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
 * - The iframe is sandboxed with `FRAME_SANDBOX`. Pages that allow nested frames start at the
 *   render origin's shell so they can have their own frame policy. Only a pending load supplies
 *   HTML to that shell, once. Other pages load through `srcdoc` and inherit the editor policy.
 * - Every `ready` from the iframe window starts a new channel: a fresh frame id is sent in `init`,
 *   so messages of an earlier document (or an earlier load of the same one) no longer match.
 * - `css`, `managedCss` and token sheet changes are sent as `replaceSheet`, and token attribute
 *   changes as `setHtmlAttributes`, never reloading; other changes recompose and reload once,
 *   `reloadDelayMs` after the last one.
 * - Frame messages are untrusted data about this frame: sizes are capped, errors are bounded, and
 *   `size` messages are coalesced to one applied update per animation frame.
 * - The input's snapshot is composed into the document, so a new snapshot reloads it. Its runtime
 *   replays it after every load and reports the outcome (`snapshotReady` / `snapshotError`),
 *   kept in the state with the snapshot it belongs to until the next load or `ready`.
 * - With `onThumbnail` and a capture target, a thumbnail is asked for after every load, sheet swap
 *   and target change, at most once per `CAPTURE_MIN_INTERVAL_MS`. Each request is bound to the
 *   target and input it was made for; only an answer to the latest one is passed on, once, and
 *   not while a reload is pending or after the target changed. Nothing is asked for while the
 *   iframe shows another document than the target's (e.g. a page switch whose source has not
 *   synced yet).
 * - A `ready` the host did not cause is handled at most once per `HANDSHAKE_MIN_INTERVAL_MS`.
 * - Navigation away from the page is detected by counting documents, not by asking the page:
 *   writing the page fires one `load` event, and every later one means the frame navigated (a
 *   navigation blocked by the editor CSP still fires one in Chromium, for its error page, and in
 *   WebKit). Each document of ours posts one `ready`, from the runtime script before any page
 *   code runs, so a busy page cannot delay it. Each `load` is matched with one `ready` on its own:
 *   one delivered before it (since the previous `load`, at most `navigationCheckMs` earlier) or
 *   within its window after it (`LATE_READY_MS` for the first, `navigationCheckMs` for later
 *   ones). An extra `load` left unmatched means the frame shows a foreign document: it is flagged
 *   `navigated` and its document loaded again, once until new content (an edit or a document
 *   switch) is loaded; a page that keeps navigating is only flagged. New content pending when a
 *   check fails is loaded normally instead. The frame window is cross-origin either way (sandbox
 *   without `allow-same-origin`), so its location cannot tell our document from another one.
 * - Known limitations: a navigation started while the page is still loading replaces its only
 *   `load` event and is not detected; a `ready` forged by page code just before it navigates
 *   hides that navigation; Firefox fires no `load` for a blocked navigation (the document stays).
 *   In every case the editor CSP still blocks the request; only the restore is missed.
 */
export function createFrameHost<Target extends CaptureTarget = CaptureTarget>({
  iframe,
  shellUrl,
  compose,
  messages = window,
  onThumbnail,
  onElementSelected,
  onEscape,
  onPrototypeEvent,
  reloadDelayMs = RELOAD_DEBOUNCE_MS,
  navigationCheckMs = NAVIGATION_CHECK_MS,
  createFrameId = randomFrameId,
  requestFrame = defaultRequestFrame,
}: FrameHostOptions<Target>): FrameHost<Target> {
  iframe.setAttribute("sandbox", FRAME_SANDBOX);
  iframe.setAttribute("referrerpolicy", FRAME_REFERRER_POLICY);

  let state = INITIAL_STATE;
  const listeners = new Set<() => void>();
  let prototypeFlows: PrototypeBinding[] | null = null;
  let frameId: string | null = null;
  let latest: FrameDocumentInput | null = null;
  let latestDocumentId = "";
  let shownHtml = "";
  let pendingShellHtml: string | null = null;
  const classOverrides = new Map<string, string | null>();
  let loadedKey: string | null = null;
  /** The document the iframe shows (loaded, plus the sheets swapped in since). */
  let shownDocumentId: string | null = null;
  /** Sheets as written in the loaded document, and as they should be now. */
  let composedSheets: Sheets = {};
  let wantedSheets: Sheets = {};
  /** The `<html>` token attributes in the loaded document, and as they should be now. */
  let composedAttributes = "[]";
  let wantedAttributes = "[]";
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
    requestInspect();
  };

  const sendAttributes = (input: FrameDocumentInput) => {
    const target = iframe.contentWindow;
    if (frameId === null || !target) return;
    const attributes = { ...input.htmlAttributes };
    postToFrame(target, hostMessage(frameId, { type: "setHtmlAttributes", attributes }));
    requestInspect();
  };

  /** The latest capture request, until answered; answers to anything else are dropped. */
  let pendingCapture: { seq: number; target: Target; input: FrameDocumentInput } | null = null;
  let captureTarget: Target | null = null;
  let captureSeq = 0;
  let lastCaptureAt = -Infinity;
  let captureTimer: ReturnType<typeof setTimeout> | null = null;
  let lastDownloadAt = -Infinity;
  /** Whether the next `ready` answers a load of ours, and when an unasked one was last handled. */
  let awaitingReady = false;
  let lastUnaskedReadyAt = -Infinity;
  let readyTimer: ReturnType<typeof setTimeout> | null = null;
  /** `load` events since the last page document was supplied. */
  let loadEvents = 0;
  /** The latest `load` still waiting for its `ready`, and until when a late one counts. */
  let unmatchedLoad: { until: number } | null = null;
  /** When a `ready` arrived that no `load` has claimed yet (it precedes its own `load`). */
  let earlyReadyAt: number | null = null;
  let checkTimer: ReturnType<typeof setTimeout> | null = null;
  /** The frame was restored once since the last edit or document switch: it is not again. */
  let restored = false;
  let mode: FrameMode = "board";
  let trackRects: boolean | "all" = false;
  const wantsRects = () => mode === "edit" || !!trackRects;
  let commentSeq = 0;
  let finishPick: ((target: Awaited<ReturnType<CommentPick>>) => void) | null = null;
  /** A `selectAt` waiting for the runtime of the current document. */
  let pendingPick: { x: number; y: number } | null = null;
  /** The snapshot composed into the loaded document, which its runtime replays. */
  let loadedSnapshot: FrameSnapshot | null = null;
  let inspectTarget: InspectTarget | null = null;
  let inspectSeq = 0;
  /** The request in flight (null: none), and whether something changed since it was sent. */
  let inspectPending: { seq: number; target: InspectTarget } | null = null;
  let inspectStale = false;
  let inspectTimeout: ReturnType<typeof setTimeout> | null = null;
  let inspectThrottle: ReturnType<typeof setTimeout> | null = null;

  /** Forgets the request in flight: its answer, if any, is dropped. */
  const dropInspectPending = () => {
    inspectPending = null;
    if (inspectTimeout !== null) clearTimeout(inspectTimeout);
    inspectTimeout = null;
  };

  const post = (body: Parameters<typeof hostMessage>[1]) => {
    const target = iframe.contentWindow;
    if (frameId === null || !target) return false;
    postToFrame(target, hostMessage(frameId, body));
    return true;
  };

  /** Tells the runtime the mode and sends a waiting pick; nothing before it runs. */
  const subscribeRects = () =>
    post({ type: "subscribeRects", enabled: wantsRects(), all: trackRects === "all" });
  const sendMode = () => {
    if (!post({ type: "setMode", mode })) return;
    subscribeRects();
    if (mode === "edit" && pendingPick !== null) {
      post({ type: "selectAt", ...pendingPick });
      pendingPick = null;
    }
  };

  /** Asks for the inspected element, or marks the request in flight stale. */
  const requestInspect = () => {
    if (inspectTarget === null) return;
    if (inspectPending !== null) {
      inspectStale = true;
      return;
    }
    inspectSeq += 1;
    const { vid, properties, tokens } = inspectTarget;
    const seq = inspectSeq;
    if (
      post({
        type: "getElementInfo",
        seq,
        vid,
        properties: [...properties],
        ...(tokens && { tokens }),
      })
    ) {
      inspectPending = { seq, target: inspectTarget };
      inspectStale = false;
      // A runtime that failed to answer must not stop the updates.
      inspectTimeout = setTimeout(() => {
        inspectTimeout = null;
        if (inspectPending?.seq !== seq) return;
        inspectPending = null;
        requestInspect();
      }, INSPECT_TIMEOUT_MS);
    }
  };

  /** Asks for the inspected element after a layout change, throttled. */
  const scheduleInspect = () => {
    if (inspectTarget === null || inspectThrottle !== null) return;
    inspectThrottle = setTimeout(() => {
      inspectThrottle = null;
      requestInspect();
    }, INSPECT_THROTTLE_MS);
  };

  const sameInspected = (a: InspectedElement | null | undefined, b: InspectedElement) =>
    a?.vid === b.vid && JSON.stringify(a.info) === JSON.stringify(b.info);

  const onElementInfo = (seq: number, info: ElementInfo | null) => {
    const request = inspectPending;
    if (request?.seq !== seq) return;
    dropInspectPending();
    if (request.target !== inspectTarget) {
      requestInspect();
      return;
    }
    // An answer for another vid (forged by the page) is no answer.
    const answer = info === null || info.vid === request.target.vid ? info : null;
    const inspected = { vid: request.target.vid, info: answer };
    if (!sameInspected(state.inspected, inspected)) setState({ ...state, inspected });
    if (inspectStale) requestInspect();
  };

  const cancelCheck = () => {
    if (checkTimer !== null) clearTimeout(checkTimer);
    checkTimer = null;
  };

  const expectDocument = () => {
    awaitingReady = true;
    loadEvents = 0;
    unmatchedLoad = null;
    earlyReadyAt = null;
  };

  const load = (input: FrameDocumentInput, restore = false) => {
    dropPendingSize();
    cancelCheck();
    if (readyTimer !== null) clearTimeout(readyTimer);
    readyTimer = null;
    finishPick?.(null);
    frameId = null;
    pendingCapture = null;
    dropInspectPending();
    if (!restore) restored = false;
    if (!restore && state.navigated) setState({ ...state, navigated: false });
    shownHtml = input.source.html;
    classOverrides.clear();
    loadedKey = documentKey(input);
    shownDocumentId = latestDocumentId;
    composedSheets = sheetsOf(input);
    wantedSheets = composedSheets;
    composedAttributes = attributesOf(input);
    wantedAttributes = composedAttributes;
    if (state.errors.length > 0 || state.suppressed > 0 || state.rects !== null) {
      setState({ ...state, errors: [], suppressed: 0, rects: null });
    }
    loadedSnapshot = input.snapshot ?? null;
    // The channel of the old document is gone: so is its outcome and its recording.
    dropRecording();
    if (state.snapshot) setState({ ...state, snapshot: null });
    const html = compose(input);
    if (shellUrl) {
      pendingShellHtml = html;
      iframe.removeAttribute("srcdoc");
      iframe.src = shellUrl;
    } else {
      expectDocument();
      iframe.srcdoc = html;
    }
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

  /**
   * Skip the shell's own load. The first `load` after supplying the page belongs to it. Later
   * loads are navigations, each of which needs a matching runtime `ready`.
   */
  const onLoad = () => {
    if (disposed || pendingShellHtml !== null) return;
    loadEvents += 1;
    cancelCheck();
    const now = Date.now();
    const early = earlyReadyAt !== null && now - earlyReadyAt <= navigationCheckMs;
    earlyReadyAt = null;
    if (early) {
      unmatchedLoad = null;
      return;
    }
    const first = loadEvents === 1;
    unmatchedLoad = { until: now + (first ? LATE_READY_MS : navigationCheckMs) };
    if (!first) checkTimer = setTimeout(onCheckTimeout, navigationCheckMs);
  };

  /** Pairs a `ready` with the `load` waiting for it, or keeps it for the next `load`. */
  const matchReady = () => {
    if (unmatchedLoad !== null && Date.now() <= unmatchedLoad.until) {
      unmatchedLoad = null;
      cancelCheck();
      return;
    }
    earlyReadyAt = Date.now();
  };

  const onCheckTimeout = () => {
    checkTimer = null;
    if (disposed || !latest || unmatchedLoad === null) return;
    if (reloadTimer !== null) {
      // New content is waiting: it replaces the foreign document as a normal load.
      clearTimeout(reloadTimer);
      reloadTimer = null;
      load(latest);
      return;
    }
    if (!state.navigated) setState({ ...state, navigated: true });
    if (restored) return;
    restored = true;
    load(latest, true);
  };

  /** Handles `ready` now, or later when the page keeps reloading itself. */
  const onReadyMessage = () => {
    matchReady();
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

  let smartSeq = 0;
  let answerSmart: ((elements: SmartElement[]) => void) | null = null;
  const onReady = () => {
    answerSmart?.([]);
    dropPendingSize();
    frameId = createFrameId();
    // Requests to the previous channel get no answer.
    dropInspectPending();
    const target = iframe.contentWindow;
    if (!target) return;
    postToFrame(target, hostMessage(frameId, { type: "init" }));
    if (prototypeFlows) post({ type: "setPrototype", flows: prototypeFlows });
    if (mode !== "board" || trackRects) sendMode();
    // Sheets edited between composing the document and its runtime starting.
    for (const [id, css] of Object.entries(wantedSheets)) {
      if (composedSheets[id] !== css) sendSheet(id, css);
    }
    for (const [vid, value] of classOverrides) post({ type: "setElementClass", vid, value });
    if (wantedAttributes !== composedAttributes && latest) sendAttributes(latest);
    requestCapture();
    requestInspect();
    if (state.errors.length > 0 || state.suppressed > 0) {
      setState({ ...state, errors: [], suppressed: 0 });
    }
    // Every start of the document replays its snapshot again, and records anew.
    dropRecording();
    if (state.snapshot) setState({ ...state, snapshot: null });
  };

  /**
   * The recording of the loaded document as received; published to the state at most once per
   * animation frame (typing replaces its action at every key), and at once when it starts or ends.
   */
  let recorded: {
    active: boolean;
    truncated: boolean;
    actions: RecordedAction[];
    sizes: number[];
    bytes: number;
  } | null = null;
  let cancelRecordingFrame: (() => void) | null = null;

  const publishRecording = () => {
    cancelRecordingFrame?.();
    cancelRecordingFrame = null;
    if (disposed) return;
    const recording = recorded && {
      active: recorded.active,
      truncated: recorded.truncated,
      actions: recorded.actions.slice(),
    };
    setState({ ...state, recording });
  };

  /** Forgets the recording: its document is gone or about to be replaced. */
  const dropRecording = () => {
    recorded = null;
    cancelRecordingFrame?.();
    cancelRecordingFrame = null;
    if (state.recording) setState({ ...state, recording: null });
  };

  /** Published at once only on a transition (started, truncated, stopped); repeats are ignored. */
  const onRecordingMessage = (recording: boolean, truncated: boolean) => {
    if (!loadedSnapshot?.record) return;
    if (recording && recorded === null) {
      recorded = { active: true, truncated, actions: [], sizes: [], bytes: 0 };
    } else if (recorded?.active && !recording) {
      // Stopped: the final state, with the actions still waiting for their frame.
      recorded.active = false;
      recorded.truncated ||= truncated;
    } else if (recorded?.active && truncated && !recorded.truncated) {
      recorded.truncated = true;
    } else {
      return;
    }
    publishRecording();
  };

  const onRecordedAction = (index: number, value: unknown) => {
    // Indexes go up one at a time; a known one replaces its action (typing that went on).
    if (!recorded?.active || recorded.truncated || index > recorded.actions.length) return;
    const parsed = RecordedAction.safeParse(value);
    if (!parsed.success) return;
    const size = recordingSize(parsed.data);
    const bytes = recorded.bytes - (recorded.sizes[index] ?? 0) + size;
    if (bytes > MAX_RECORDING_BYTES) {
      recorded.truncated = true;
    } else {
      recorded.actions[index] = parsed.data;
      recorded.sizes[index] = size;
      recorded.bytes = bytes;
    }
    cancelRecordingFrame ??= requestFrame(publishRecording);
  };

  const onFrameMessage = (message: FrameMessage) => {
    switch (message.type) {
      case "ready":
        onReadyMessage();
        return;
      case "thumbnail":
        onThumbnailMessage(message.seq, message.image);
        return;
      case "download": {
        const now = performance.now();
        if (now - lastDownloadAt < DOWNLOAD_MIN_INTERVAL_MS) return;
        lastDownloadAt = now;
        saveDownload(message);
        return;
      }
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
      case "rects":
        if (wantsRects()) {
          setState({
            ...state,
            rects: message.rects,
            scrollX: message.scrollX,
            scrollY: message.scrollY,
          });
          // Layout changed: computed sizes may have too.
          scheduleInspect();
        }
        return;
      case "elementInfo":
        onElementInfo(message.seq, message.info);
        return;
      case "commentTarget":
        if (message.seq === commentSeq)
          finishPick?.(
            message.vid && message.rect ? { vid: message.vid, rect: message.rect } : null,
          );
        return;
      case "elementSelected":
        if (mode === "edit") {
          onElementSelected?.({
            vid: message.vid,
            rect: message.rect,
            tag: message.tag,
            ...(message.menu ? { menu: message.menu } : {}),
          });
        }
        return;
      case "flow:trigger":
      case "flow:end":
        if (
          prototypeFlows?.some(
            (f) =>
              f.flowId === message.flowId &&
              (message.type === "flow:trigger" || f.trigger === "hover" || f.trigger === "press"),
          )
        )
          onPrototypeEvent?.(message);
        return;
      case "flow:elements":
        if (message.seq === smartSeq) answerSmart?.(message.elements);
        return;
      case "flow:miss":
      case "flow:ready":
      case "flow:key":
      case "flow:linkWarning":
        if (prototypeFlows) onPrototypeEvent?.(message);
        return;
      case "escape":
        if (mode !== "board") onEscape?.();
        return;
      case "snapshotReady":
        if (loadedSnapshot) {
          setState({ ...state, snapshot: { snapshot: loadedSnapshot, repairs: message.repairs } });
        }
        return;
      case "snapshotError":
        if (loadedSnapshot) {
          const { actionIndex, reason, repairs } = message;
          const failure = { actionIndex, reason };
          setState({ ...state, snapshot: { snapshot: loadedSnapshot, repairs, failure } });
        }
        return;
      case "recording":
        onRecordingMessage(message.recording, message.truncated);
        return;
      case "recordedAction":
        onRecordedAction(message.index, message.action);
        return;
      default:
        return;
    }
  };

  const onMessage = (event: MessageEvent) => {
    if (pendingShellHtml !== null) {
      const target = iframe.contentWindow;
      if (!target || event.source !== target || !isShellReady(event.data)) return;
      const message: ShellDocument = {
        channel: SHELL_CHANNEL,
        type: SHELL_DOCUMENT,
        html: pendingShellHtml,
      };
      pendingShellHtml = null;
      expectDocument();
      // The sandbox gives the shell an opaque origin.
      target.postMessage(message, "*");
      return;
    }
    const message = readFrameMessage(event, {
      source: iframe.contentWindow,
      frameId: frameId ?? "",
    });
    if (message) onFrameMessage(message);
  };
  messages.addEventListener("message", onMessage);
  iframe.addEventListener("load", onLoad);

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
      for (const [id, css] of Object.entries(sheetsOf(input))) {
        if (wantedSheets[id] === css) continue;
        wantedSheets = { ...wantedSheets, [id]: css };
        sendSheet(id, css);
        swapped = true;
      }
      const attributes = attributesOf(input);
      if (attributes !== wantedAttributes) {
        wantedAttributes = attributes;
        sendAttributes(input);
        swapped = true;
      }
      const key = documentKey(input);
      if (
        input.tailwindCss &&
        frameId &&
        shownDocumentId === documentId &&
        shownHtml !== input.source.html &&
        !input.dataset &&
        !input.snapshot &&
        !input.source.html.includes("{{") &&
        documentKey({ ...input, source: { ...input.source, html: shownHtml } }) === loadedKey
      ) {
        const changes = classChanges(shownHtml, input.source.html);
        if (changes) {
          for (const [vid, value] of changes) {
            classOverrides.set(vid, value);
            post({ type: "setElementClass", vid, value });
          }
          shownHtml = input.source.html;
          loadedKey = key;
          swapped = true;
          requestInspect();
        }
      }
      if (key === loadedKey) {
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
    cancelReload() {
      if (reloadTimer === null) return;
      clearTimeout(reloadTimer);
      reloadTimer = null;
    },
    setCaptureTarget(target) {
      if (disposed || target === captureTarget) return;
      captureTarget = target;
      requestCapture();
    },
    collectSmart() {
      answerSmart?.([]);
      if (disposed || !prototypeFlows || !post({ type: "flow:collect", seq: ++smartSeq }))
        return Promise.resolve([]);
      return new Promise((resolve) => {
        const timer = setTimeout(() => answerSmart?.([]), 350);
        answerSmart = (elements) => {
          clearTimeout(timer);
          answerSmart = null;
          resolve(elements);
        };
      });
    },
    setPrototype(flows) {
      if (disposed || flows === prototypeFlows) return;
      prototypeFlows = flows;
      post({ type: "setPrototype", flows });
    },
    setMode(next) {
      if (disposed || next === mode) return;
      mode = next;
      if (mode !== "edit") pendingPick = null;
      sendMode();
      if (!wantsRects() && state.rects !== null) setState({ ...state, rects: null });
    },
    setTrackRects(track) {
      if (disposed || track === trackRects) return;
      trackRects = track;
      subscribeRects();
      if (!wantsRects() && state.rects !== null) setState({ ...state, rects: null });
    },
    commentAt(point) {
      finishPick?.(null);
      return new Promise((resolve) => {
        const seq = ++commentSeq;
        const timer = setTimeout(() => finish(null), 500);
        function finish(target: Awaited<ReturnType<CommentPick>>) {
          clearTimeout(timer);
          finishPick = null;
          resolve(target);
        }
        finishPick = finish;
        if (disposed || !post({ type: "commentAt", seq, x: point.x, y: point.y })) finish(null);
      });
    },
    selectAt(point) {
      if (disposed) return;
      pendingPick = { x: point.x, y: point.y };
      if (mode === "edit") sendMode();
    },
    stopRecording() {
      if (disposed || !recorded?.active) return;
      post({ type: "stopRecording" });
    },
    inspect(target) {
      if (disposed || target === inspectTarget) return;
      inspectTarget = target;
      inspectStale = false;
      if (state.inspected) setState({ ...state, inspected: null });
      if (target === null) {
        dropInspectPending();
        return;
      }
      if (inspectPending === null) requestInspect();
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
      finishPick?.(null);
      answerSmart?.([]);
      dropPendingSize();
      cancelRecordingFrame?.();
      cancelRecordingFrame = null;
      if (reloadTimer !== null) clearTimeout(reloadTimer);
      reloadTimer = null;
      if (captureTimer !== null) clearTimeout(captureTimer);
      captureTimer = null;
      if (readyTimer !== null) clearTimeout(readyTimer);
      readyTimer = null;
      cancelCheck();
      pendingCapture = null;
      dropInspectPending();
      if (inspectThrottle !== null) clearTimeout(inspectThrottle);
      inspectThrottle = null;
      listeners.clear();
      messages.removeEventListener("message", onMessage);
      iframe.removeEventListener("load", onLoad);
    },
  };
}
