/**
 * Message types exchanged over `postMessage` between the host (the web app board) and the runtime
 * inside a frame. This module has no dependencies so the runtime bundle stays small: the runtime
 * validates host messages with the tiny guards below, while the host validates frame messages
 * with the zod schemas in `protocol.ts`, which are checked against these types at compile time.
 *
 * Every message carries the `virta` channel marker and the protocol version. Messages that do not
 * match the version are ignored by both sides.
 */

export const PROTOCOL_CHANNEL = "virta";
export const PROTOCOL_VERSION = 1;

/** Error texts are truncated by the runtime and capped by the host schema. */
export const MAX_ERROR_MESSAGE_LENGTH = 2000;
export const MAX_ERROR_STACK_LENGTH = 8000;
export const MAX_ERROR_SOURCE_LENGTH = 2000;
export const MAX_FRAME_ID_LENGTH = 64;
/** Elements whose `data-vid` is longer than this are left out of rect maps (real vids have 8). */
export const MAX_VID_LENGTH = 64;
/** Longest tag name an `elementSelected` carries; longer custom element names are cut. */
export const MAX_TAG_LENGTH = 64;
/** Computed properties one `getElementInfo` may ask for; further names are ignored. */
export const MAX_INSPECTED_PROPERTIES = 128;
/** Longest property name, computed value, attribute value or text an `elementInfo` carries. */
export const MAX_INSPECTED_LENGTH = 2000;
/** Attributes an `elementInfo` carries; further ones are left out. */
export const MAX_INSPECTED_ATTRIBUTES = 64;
/** Custom properties an `elementInfo` lists as used; further ones are left out. */
export const MAX_INSPECTED_TOKENS = 64;
/** A rect map holds at most this many rects; the rest are dropped and `truncated` is set. */
export const MAX_RECTS = 5000;
/** Longest thumbnail data URL, in characters; larger captures are not sent. */
export const MAX_THUMBNAIL_LENGTH = 2_000_000;
/** Largest thumbnail bitmap: edges and area, in pixels. Larger documents are scaled down. */
export const MAX_THUMBNAIL_WIDTH = 1024;
export const MAX_THUMBNAIL_HEIGHT = 8192;
export const MAX_THUMBNAIL_PIXELS = 1024 * 4096;
/**
 * Thumbnails are bitmaps only: WebP, or PNG where WebP encoding is missing. Never SVG, which would
 * carry a serialized copy of the page DOM (including fields hidden from view).
 */
export const THUMBNAIL_PREFIXES = ["data:image/webp;base64,", "data:image/png;base64,"] as const;

/**
 * Attribute of `<html>` carrying the `SnapshotConfig` (JSON) of the frame document. The runtime
 * reads and removes it before any page script runs. Must match `SNAPSHOT_ATTRIBUTE` of
 * `@virta/render`, which composes it.
 */
export const SNAPSHOT_ATTRIBUTE = "data-virta-snapshot";
/** The `snapshotError` reason when the snapshot engine is not there (not composed, or blocked). */
export const SNAPSHOT_ENGINE_UNAVAILABLE = "The snapshot engine did not load";
/** A `snapshotError` reason is truncated to this length. */
export const MAX_SNAPSHOT_REASON_LENGTH = 2000;
/** Repair proposals sent per replay; further ones are dropped. */
export const MAX_SNAPSHOT_REPAIRS = 1000;
/** Actions one recording may stream; the recorder stops sending further ones. */
export const MAX_RECORDED_ACTIONS = 1000;
/** Serialized size (UTF-8 bytes of the JSON) all actions of one recording may take together. */
export const MAX_RECORDING_BYTES = 256 * 1024;

/** UTF-8 length of a well-formed string (e.g. `JSON.stringify` output), without encoding it. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      // A surrogate pair: one code point of four bytes.
      bytes += 4;
      i++;
    } else bytes += 3;
  }
  return bytes;
}
/** Longest text a recorded `type` or `setValue` carries, and longest selected value. */
export const MAX_RECORDED_TEXT_LENGTH = 10_000;
/** Most values a recorded `select` carries. */
export const MAX_RECORDED_VALUES = 100;
/** Longest key name of a recorded `press` (`AudioVolumeMute` and the like fit). */
export const MAX_RECORDED_KEY_LENGTH = 32;
/** Longest CSS selector fallback of a recorded target; a longer one is left out. */
export const MAX_RECORDED_SELECTOR_LENGTH = 1000;
/** Longest role, accessible name or text fallback of a recorded target. */
export const MAX_RECORDED_FALLBACK_LENGTH = 200;

/**
 * The snapshot a frame document replays (05 · Execution), composed into the document by the host
 * (`SNAPSHOT_ATTRIBUTE`) rather than sent as a message: determinism has to be installed before the
 * first page script, which no message from the host can be sure to precede. A new snapshot or
 * seed is a new document.
 */
export interface SnapshotConfig {
  /** Seed of the page randomness: the snapshot id, or the page id for its default state. */
  seed: string;
  /** `Page.deterministic`. */
  deterministic: boolean;
  /** The snapshot actions (`Action[]` of `@virta/schema`), validated by the host. */
  actions: unknown[];
  /**
   * Record the user's interactions once the replay is done (05 · Recorder): they stream to the
   * host as `recordedAction` until `stopRecording`. Starting or ending a recording is a new
   * document, so the recording always starts from the replayed state.
   */
  record?: boolean;
}

/** A target found through a fallback on an element with its own vid (`Snapshot.repair`). */
export interface SnapshotRepair {
  actionIndex: number;
  proposedVid: string;
}

interface Envelope {
  channel: typeof PROTOCOL_CHANNEL;
  v: typeof PROTOCOL_VERSION;
}

// Host → frame. Every host message names the frame id it was meant for.

/**
 * Assigns the frame id. The runtime accepts the first `init` coming from its parent window and
 * from then on only messages carrying that frame id. Its replies go to the origin that sent it.
 */
export interface InitMessage extends Envelope {
  type: "init";
  frameId: string;
}

/** Liveness probe, answered with `pong` carrying the same `seq`. */
export interface PingMessage extends Envelope {
  type: "ping";
  frameId: string;
  seq: number;
}

/** Asks for one `rects` message carrying the same `seq`. */
export interface RequestRectsMessage extends Envelope {
  type: "requestRects";
  frameId: string;
  seq: number;
}

/**
 * Turns change-driven `rects` messages (with `seq: null`) on or off. Enabling sends a map right
 * away, then again after mutations, resizes and scrolls, throttled.
 */
export interface SubscribeRectsMessage extends Envelope {
  type: "subscribeRects";
  frameId: string;
  enabled: boolean;
  /** Include elements without prototype flows for comment anchors. */
  all?: boolean;
}

/**
 * Replaces the text of the `<style data-virta-sheet="<id>">` element in the frame `<head>`
 * without reloading. Unknown ids are ignored.
 */
export interface ReplaceSheetMessage extends Envelope {
  type: "replaceSheet";
  frameId: string;
  id: string;
  css: string;
}

/**
 * Replaces the token attributes of the frame `<html>` (`data-mode-*`, flags) as a whole: those set
 * before (composed or by an earlier message) and absent here are removed. `data-virta-*` names
 * and the page's own attributes are never touched.
 */
export interface SetHtmlAttributesMessage extends Envelope {
  type: "setHtmlAttributes";
  frameId: string;
  attributes: Record<string, string>;
}

/**
 * Asks for one `thumbnail` carrying the same `seq`, captured once the document has been idle for
 * a moment. A later `capture` replaces a pending one.
 */
export interface CaptureMessage extends Envelope {
  type: "capture";
  frameId: string;
  seq: number;
}

/**
 * How the frame is used on the board (03 · Frame modes). `board`: the page only shows. `interact`:
 * the page is used as in a browser. `edit`: the runtime highlights the hovered element, a click
 * selects it (`elementSelected`) and never reaches page scripts.
 */
export type FrameMode = "board" | "interact" | "edit";
export const FRAME_MODES: readonly FrameMode[] = ["board", "interact", "edit"];

/** Sets the frame mode; the runtime starts in `board`. */
export interface SetModeMessage extends Envelope {
  type: "setMode";
  frameId: string;
  mode: FrameMode;
}

/**
 * In `edit` mode, selects the element at a point of the frame viewport (CSS pixels), as a click
 * there would; ignored in the other modes.
 */
export interface SelectAtMessage extends Envelope {
  type: "selectAt";
  frameId: string;
  x: number;
  y: number;
}

/**
 * Asks for one `elementInfo` carrying the same `seq`: what the visual editor's panels show of the
 * element carrying `vid` (its first one in document order). `properties` are CSS property names
 * (`padding-top`, `--brand`) read from its computed style.
 */
export interface GetElementInfoMessage extends Envelope {
  type: "getElementInfo";
  frameId: string;
  seq: number;
  vid: string;
  properties: string[];
  /** Also list the custom properties the element's rules use (`ElementInfo.tokens`). */
  tokens?: boolean;
}

/** Ends the recording: the runtime sends the final scroll positions, then `recordingStopped`. */
export interface StopRecordingMessage extends Envelope {
  type: "stopRecording";
  frameId: string;
}

export type PrototypeBinding = {
  flowId: string;
  vid: string;
  trigger: "click" | "hover" | "press" | "submit" | "keydown" | "after-delay";
  key?: string;
  delayMs?: number;
};

export type SmartElement = {
  image?: string;
  vid: string;
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
  css: string;
  text: string;
};

export type HostMessage =
  | (Envelope & { type: "flow:collect"; frameId: string; seq: number })
  | (Envelope & { type: "setPrototype"; frameId: string; flows: PrototypeBinding[] | null })
  | InitMessage
  | PingMessage
  | RequestRectsMessage
  | SubscribeRectsMessage
  | ReplaceSheetMessage
  | (Envelope & { type: "setElementClass"; frameId: string; vid: string; value: string | null })
  | SetHtmlAttributesMessage
  | CaptureMessage
  | SetModeMessage
  | (Envelope & { type: "commentAt"; frameId: string; seq: number; x: number; y: number })
  | SelectAtMessage
  | GetElementInfoMessage
  | StopRecordingMessage;

// Frame → host. `frameId` is null only on `ready`, sent before the host assigned one.

/** Posted once when the runtime starts, so the host can answer with `init`. */
export interface ReadyMessage extends Envelope {
  type: "ready";
  frameId: null;
}

export interface PongMessage extends Envelope {
  type: "pong";
  frameId: string;
  seq: number;
}

export type FrameErrorKind = "error" | "unhandledrejection" | "console" | "warning";

/** A JS error of the page: uncaught exception, unhandled rejection or `console.error` call. */
export interface ErrorMessage extends Envelope {
  type: "error";
  frameId: string;
  kind: FrameErrorKind;
  message: string;
  stack?: string;
  /** Script URL of an uncaught exception (`about:srcdoc` for inline scripts). */
  source?: string;
  line?: number;
  column?: number;
}

/** Errors dropped by the rate limit since the last report. */
export interface ErrorsSuppressedMessage extends Envelope {
  type: "errorsSuppressed";
  frameId: string;
  count: number;
}

/**
 * Content size of the document in CSS pixels, sent after load and whenever it changes. `height`
 * is the height of the laid out content, not of the viewport: an auto height frame resized to it
 * reports the same value again. `width` is the scroll width, at least the viewport width.
 */
export interface SizeMessage extends Envelope {
  type: "size";
  frameId: string;
  width: number;
  height: number;
}

/** Border box of an element relative to the document (scroll offsets added). */
export interface VidRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Rects of the `[data-vid]` elements that have a layout box, in document order. One vid may map
 * to several elements (parser clones, page scripts), hence an array per vid.
 */
export interface RectsMessage extends Envelope {
  type: "rects";
  frameId: string;
  /** The `seq` of the `requestRects` answered, null for subscription updates. */
  seq: number | null;
  scrollX?: number;
  scrollY?: number;
  rects: Record<string, VidRect[]>;
  /** True when the document had more than `MAX_RECTS` rects and the rest were left out. */
  truncated: boolean;
}

/**
 * Static image of the viewport of the document, answering the `capture` with the same `seq`: a
 * data URL starting with one of `THUMBNAIL_PREFIXES`, at most `MAX_THUMBNAIL_LENGTH` long, whose
 * bitmap fits `MAX_THUMBNAIL_WIDTH`, `MAX_THUMBNAIL_HEIGHT` and `MAX_THUMBNAIL_PIXELS`.
 */
export interface ThumbnailMessage extends Envelope {
  type: "thumbnail";
  frameId: string;
  seq: number;
  image: string;
}

/**
 * The element clicked in `edit` mode. `vid` is its `data-vid`, or null for an element that is not
 * in the page source (created by page script). `rect` is its border box relative to the document,
 * like the rects of `rects`; `tag` its lowercase tag name.
 */
export interface ElementSelectedMessage extends Envelope {
  type: "elementSelected";
  frameId: string;
  vid: string | null;
  rect: VidRect;
  menu?: {
    x: number;
    y: number;
    inputType: string;
    toggle: boolean;
    open: boolean;
    implicitSummary?: boolean;
    selector?: string;
  };
  tag: string;
}

/**
 * The rendered state of one element, as the page shows it now (page scripts included). Values are
 * cut at `MAX_INSPECTED_LENGTH` characters: the page source stays the reference for what is
 * written.
 */
export interface ElementInfo {
  vid: string;
  /** Lowercase tag name, cut at `MAX_TAG_LENGTH`. */
  tag: string;
  /** Attributes in source order, at most `MAX_INSPECTED_ATTRIBUTES`. */
  attributes: { name: string; value: string }[];
  /** `textContent` of the element. */
  text: string;
  /** The element has no element children (text only, or empty). */
  textOnly: boolean;
  /** Computed values of the properties asked for, by property name. */
  styles: Record<string, string>;
  /** Border box relative to the document, as in `rects`. */
  rect: VidRect;
  /** The parent element's layout (fill sizing and alignment depend on it); null at the top. */
  parent: { tag: string; display: string; flexDirection: string } | null;
  /**
   * Custom properties referenced with `var()` by the style rules that match the element (in
   * readable sheets, under media conditions that hold) and by its `style` attribute, in order,
   * with their value on the element; at most `MAX_INSPECTED_TOKENS`. Only when asked for.
   */
  tokens?: { name: string; value: string }[];
}

/** Answers the `getElementInfo` with the same `seq`; `info` is null when no element has the vid. */
export interface ElementInfoMessage extends Envelope {
  type: "elementInfo";
  frameId: string;
  seq: number;
  info: ElementInfo | null;
}

/** Escape was pressed inside the frame in `interact` or `edit` mode, where the frame has the keys. */
export interface EscapeMessage extends Envelope {
  type: "escape";
  frameId: string;
}

/** The snapshot of the document was replayed to its end. */
export interface SnapshotReadyMessage extends Envelope {
  type: "snapshotReady";
  frameId: string;
  /** Size of the document after the replay, as `size` reports it. */
  size: { width: number; height: number };
  repairs: SnapshotRepair[];
}

/**
 * The replay stopped: the page keeps the state reached before the failing action. `actionIndex`
 * is null when the replay failed outside any action.
 */
export interface SnapshotErrorMessage extends Envelope {
  type: "snapshotError";
  frameId: string;
  actionIndex: number | null;
  reason: string;
  /** Repairs proposed by the actions that ran. */
  repairs: SnapshotRepair[];
}

/**
 * An action recorded from the user's interactions (`Action` of `@virta/schema`), at `index` of the
 * recording: an index already sent replaces that action (typing that goes on in the same field).
 */
export interface RecordedActionMessage extends Envelope {
  type: "recordedAction";
  frameId: string;
  index: number;
  action: unknown;
}

/**
 * The recording started (the replay is done), was truncated or ended: `recording` tells whether
 * it goes on; `count` is the number of actions recorded so far; `truncated` that an interaction
 * did not fit the limits (`MAX_RECORDED_*`, `MAX_RECORDING_BYTES`), after which nothing more is
 * recorded.
 */
export interface RecordingMessage extends Envelope {
  type: "recording";
  frameId: string;
  recording: boolean;
  count: number;
  truncated: boolean;
}

export type FrameMessage =
  | (Envelope & { type: "flow:elements"; frameId: string; seq: number; elements: SmartElement[] })
  | (Envelope & { type: "flow:miss"; frameId: string })
  | (Envelope & { type: "flow:ready"; frameId: string })
  | (Envelope & { type: "flow:key"; frameId: string; key: "ArrowLeft" | "Escape" | "r" })
  | (Envelope & { type: "flow:trigger"; frameId: string; flowId: string })
  | (Envelope & { type: "flow:end"; frameId: string; flowId: string })
  | (Envelope & { type: "flow:linkWarning"; frameId: string; vid: string | null })
  | ReadyMessage
  | PongMessage
  | ErrorMessage
  | ErrorsSuppressedMessage
  | SizeMessage
  | RectsMessage
  | ThumbnailMessage
  | (Envelope & {
      type: "commentTarget";
      frameId: string;
      seq: number;
      vid: string | null;
      rect: VidRect | null;
    })
  | ElementSelectedMessage
  | ElementInfoMessage
  | EscapeMessage
  | SnapshotReadyMessage
  | SnapshotErrorMessage
  | RecordedActionMessage
  | RecordingMessage;

type WithoutEnvelope<T> = T extends unknown ? Omit<T, keyof Envelope | "frameId"> : never;

/** A message without channel, version and frame id, which the sending side fills in. */
export type HostMessageBody = WithoutEnvelope<HostMessage>;
export type FrameMessageBody = WithoutEnvelope<Exclude<FrameMessage, ReadyMessage>>;

/** Envelope check for host messages; the payload is checked by the handler of each type. */
export function isHostMessage(data: unknown): data is HostMessage {
  if (typeof data !== "object" || data === null) {
    return false;
  }
  const message = data as Record<string, unknown>;
  return (
    message.channel === PROTOCOL_CHANNEL &&
    message.v === PROTOCOL_VERSION &&
    typeof message.type === "string" &&
    typeof message.frameId === "string" &&
    message.frameId.length > 0 &&
    message.frameId.length <= MAX_FRAME_ID_LENGTH
  );
}
