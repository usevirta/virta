export { viewerShortcut } from "./prototype";
export { isInternalLink } from "./internal-link";
/**
 * Host side of the frame protocol (`@virta/runtime/protocol`): zod schemas for messages coming
 * from frames and helpers to build messages for them. Importing it has no side effects and it is
 * never part of the runtime bundle.
 *
 * Frame messages are untrusted: page scripts run in the same window as the runtime and can post
 * anything to the parent, so a message passing these checks only proves it came from the expected
 * iframe. The host must treat its content as data about that frame and nothing more.
 */
import { Modifier, Vid } from "@virta/schema";
import { z } from "zod";
import {
  MAX_ERROR_MESSAGE_LENGTH,
  MAX_ERROR_SOURCE_LENGTH,
  MAX_ERROR_STACK_LENGTH,
  MAX_FRAME_ID_LENGTH,
  MAX_INSPECTED_ATTRIBUTES,
  MAX_INSPECTED_LENGTH,
  MAX_INSPECTED_PROPERTIES,
  MAX_INSPECTED_TOKENS,
  MAX_RECORDED_ACTIONS,
  MAX_RECORDED_FALLBACK_LENGTH,
  MAX_RECORDED_KEY_LENGTH,
  MAX_RECORDED_SELECTOR_LENGTH,
  MAX_RECORDED_TEXT_LENGTH,
  MAX_RECORDED_VALUES,
  MAX_RECTS,
  MAX_SNAPSHOT_REASON_LENGTH,
  MAX_SNAPSHOT_REPAIRS,
  MAX_TAG_LENGTH,
  MAX_THUMBNAIL_HEIGHT,
  MAX_THUMBNAIL_LENGTH,
  MAX_THUMBNAIL_PIXELS,
  MAX_THUMBNAIL_WIDTH,
  MAX_VID_LENGTH,
  PROTOCOL_CHANNEL,
  PROTOCOL_VERSION,
  THUMBNAIL_PREFIXES,
} from "./messages";
import type * as Types from "./messages";

export {
  FRAME_MODES,
  MAX_ERROR_MESSAGE_LENGTH,
  MAX_ERROR_STACK_LENGTH,
  MAX_FRAME_ID_LENGTH,
  MAX_INSPECTED_ATTRIBUTES,
  MAX_INSPECTED_LENGTH,
  MAX_INSPECTED_PROPERTIES,
  MAX_INSPECTED_TOKENS,
  MAX_RECORDED_ACTIONS,
  MAX_RECORDED_FALLBACK_LENGTH,
  MAX_RECORDED_KEY_LENGTH,
  MAX_RECORDED_SELECTOR_LENGTH,
  MAX_RECORDED_TEXT_LENGTH,
  MAX_RECORDED_VALUES,
  MAX_RECORDING_BYTES,
  MAX_RECTS,
  MAX_SNAPSHOT_REASON_LENGTH,
  MAX_SNAPSHOT_REPAIRS,
  MAX_TAG_LENGTH,
  MAX_THUMBNAIL_HEIGHT,
  MAX_THUMBNAIL_LENGTH,
  MAX_THUMBNAIL_PIXELS,
  MAX_THUMBNAIL_WIDTH,
  MAX_VID_LENGTH,
  PROTOCOL_CHANNEL,
  PROTOCOL_VERSION,
  SNAPSHOT_ATTRIBUTE,
  SNAPSHOT_ENGINE_UNAVAILABLE,
  utf8Length,
} from "./messages";
export type {
  SmartElement,
  PrototypeBinding,
  CaptureMessage,
  FrameMode,
  GetElementInfoMessage,
  HostMessage,
  HostMessageBody,
  InitMessage,
  PingMessage,
  ReplaceSheetMessage,
  RequestRectsMessage,
  SelectAtMessage,
  SetModeMessage,
  SnapshotConfig,
  StopRecordingMessage,
  SubscribeRectsMessage,
} from "./messages";

const envelope = {
  channel: z.literal(PROTOCOL_CHANNEL),
  v: z.literal(PROTOCOL_VERSION),
};

export const FrameId = z.string().min(1).max(MAX_FRAME_ID_LENGTH);
export type FrameId = z.infer<typeof FrameId>;

export const ReadyMessage = z.object({ ...envelope, type: z.literal("ready"), frameId: z.null() });
export type ReadyMessage = z.infer<typeof ReadyMessage>;

export const PongMessage = z.object({
  ...envelope,
  type: z.literal("pong"),
  frameId: FrameId,
  seq: z.number(),
});
export type PongMessage = z.infer<typeof PongMessage>;

export const FrameErrorKind = z.enum(["error", "unhandledrejection", "console", "warning"]);
export type FrameErrorKind = z.infer<typeof FrameErrorKind>;

export const ErrorMessage = z.object({
  ...envelope,
  type: z.literal("error"),
  frameId: FrameId,
  kind: FrameErrorKind,
  message: z.string().max(MAX_ERROR_MESSAGE_LENGTH),
  stack: z.string().max(MAX_ERROR_STACK_LENGTH).optional(),
  source: z.string().max(MAX_ERROR_SOURCE_LENGTH).optional(),
  line: z.number().int().nonnegative().optional(),
  column: z.number().int().nonnegative().optional(),
});
export type ErrorMessage = z.infer<typeof ErrorMessage>;

export const ErrorsSuppressedMessage = z.object({
  ...envelope,
  type: z.literal("errorsSuppressed"),
  frameId: FrameId,
  count: z.number().int().positive(),
});
export type ErrorsSuppressedMessage = z.infer<typeof ErrorsSuppressedMessage>;

export const SizeMessage = z.object({
  ...envelope,
  type: z.literal("size"),
  frameId: FrameId,
  width: z.number().int().nonnegative(),
  height: z.number().int().nonnegative(),
});
export type SizeMessage = z.infer<typeof SizeMessage>;

export const VidRect = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
});
export type VidRect = z.infer<typeof VidRect>;

export const RectsMessage = z.object({
  ...envelope,
  type: z.literal("rects"),
  frameId: FrameId,
  seq: z.number().nullable(),
  scrollX: z.number().optional(),
  scrollY: z.number().optional(),
  rects: z
    .record(z.string().min(1).max(MAX_VID_LENGTH), z.array(VidRect).min(1).max(MAX_RECTS))
    .refine(
      (rects) => Object.values(rects).reduce((count, list) => count + list.length, 0) <= MAX_RECTS,
      { message: `At most ${MAX_RECTS} rects` },
    ),
  truncated: z.boolean(),
});
export type RectsMessage = z.infer<typeof RectsMessage>;

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

const ascii = (bytes: Uint8Array, at: number, text: string) =>
  [...text].every((char, index) => bytes[at + index] === char.charCodeAt(0));
const uint16be = (bytes: Uint8Array, at: number) => ((bytes[at] ?? 0) << 8) | (bytes[at + 1] ?? 0);
const uint16le = (bytes: Uint8Array, at: number) => (bytes[at] ?? 0) | ((bytes[at + 1] ?? 0) << 8);
const uint24le = (bytes: Uint8Array, at: number) =>
  uint16le(bytes, at) | ((bytes[at + 2] ?? 0) << 16);
const uint32be = (bytes: Uint8Array, at: number) =>
  (bytes[at] ?? 0) * 0x1000000 + (bytes[at + 1] ?? 0) * 0x10000 + uint16be(bytes, at + 2);

/** Bytes each header must at least have: everything read from it, and the whole PNG IHDR chunk. */
const PNG_HEADER_BYTES = 33;
const VP8X_HEADER_BYTES = 30;
const VP8L_HEADER_BYTES = 25;
const VP8_HEADER_BYTES = 30;

/** Pixel size read from a PNG header; null when it is not a complete one. */
function pngSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.length < PNG_HEADER_BYTES) return null;
  if (!ascii(bytes, 0, "\x89PNG\r\n\x1a\n") || uint32be(bytes, 8) !== 13) return null;
  if (!ascii(bytes, 12, "IHDR")) return null;
  return { width: uint32be(bytes, 16), height: uint32be(bytes, 20) };
}

/** Pixel size read from a WebP header; null when it is not a complete one. */
function webpSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (!ascii(bytes, 0, "RIFF") || !ascii(bytes, 8, "WEBP")) return null;
  if (ascii(bytes, 12, "VP8X") && bytes.length >= VP8X_HEADER_BYTES) {
    return { width: uint24le(bytes, 24) + 1, height: uint24le(bytes, 27) + 1 };
  }
  if (ascii(bytes, 12, "VP8L") && bytes.length >= VP8L_HEADER_BYTES && bytes[20] === 0x2f) {
    const bits = uint16le(bytes, 21) + uint16le(bytes, 23) * 0x10000;
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (
    ascii(bytes, 12, "VP8 ") &&
    bytes.length >= VP8_HEADER_BYTES &&
    bytes[23] === 0x9d &&
    bytes[24] === 0x01 &&
    bytes[25] === 0x2a
  ) {
    return { width: uint16le(bytes, 26) & 0x3fff, height: uint16le(bytes, 28) & 0x3fff };
  }
  return null;
}

/**
 * Pixel size of a thumbnail image, or null unless it is a base64 WebP or PNG data URL within
 * `MAX_THUMBNAIL_LENGTH`, with a complete header of the format its MIME type names, whose bitmap
 * fits the thumbnail limits. Checks the header only: the image must still be shown only as an
 * image.
 */
export function thumbnailSize(image: unknown): { width: number; height: number } | null {
  if (typeof image !== "string" || image.length > MAX_THUMBNAIL_LENGTH) return null;
  const prefix = THUMBNAIL_PREFIXES.find((candidate) => image.startsWith(candidate));
  if (prefix === undefined) return null;
  const body = image.slice(prefix.length);
  if (body.length % 4 !== 0 || !BASE64.test(body)) return null;
  // 44 characters hold the first 33 bytes, enough for every header read above.
  const bytes = Uint8Array.from(atob(body.slice(0, 44)), (char) => char.charCodeAt(0));
  const size = prefix === "data:image/png;base64," ? pngSize(bytes) : webpSize(bytes);
  if (
    !size ||
    size.width < 1 ||
    size.height < 1 ||
    size.width > MAX_THUMBNAIL_WIDTH ||
    size.height > MAX_THUMBNAIL_HEIGHT ||
    size.width * size.height > MAX_THUMBNAIL_PIXELS
  ) {
    return null;
  }
  return size;
}

/** A bounded WebP or PNG data URL (see `thumbnailSize`). */
export const ThumbnailImage = z
  .string()
  .max(MAX_THUMBNAIL_LENGTH)
  .refine((image) => thumbnailSize(image) !== null, { message: "Unsupported thumbnail image" });

/** The image is page content: show it only as an image (`<img>`, CSS), never as a document. */
export const ThumbnailMessage = z.object({
  ...envelope,
  type: z.literal("thumbnail"),
  frameId: FrameId,
  seq: z.number(),
  image: ThumbnailImage,
});
export type ThumbnailMessage = z.infer<typeof ThumbnailMessage>;

export const ElementSelectedMessage = z.object({
  ...envelope,
  type: z.literal("elementSelected"),
  frameId: FrameId,
  vid: z.string().min(1).max(MAX_VID_LENGTH).nullable(),
  rect: VidRect,
  menu: z
    .object({
      x: z.number(),
      y: z.number(),
      inputType: z.string().max(32),
      implicitSummary: z.boolean().optional(),
      selector: z.string().min(1).max(MAX_RECORDED_SELECTOR_LENGTH).optional(),
      toggle: z.boolean(),
      open: z.boolean(),
    })
    .optional(),
  tag: z.string().min(1).max(MAX_TAG_LENGTH),
});
export type ElementSelectedMessage = z.infer<typeof ElementSelectedMessage>;

const InspectedText = z.string().max(MAX_INSPECTED_LENGTH);

export const ElementInfo = z.object({
  vid: z.string().min(1).max(MAX_VID_LENGTH),
  tag: z.string().min(1).max(MAX_TAG_LENGTH),
  attributes: z
    .array(z.object({ name: InspectedText, value: InspectedText }))
    .max(MAX_INSPECTED_ATTRIBUTES),
  text: InspectedText,
  textOnly: z.boolean(),
  styles: z
    .record(InspectedText, InspectedText)
    .refine((styles) => Object.keys(styles).length <= MAX_INSPECTED_PROPERTIES, {
      message: `At most ${MAX_INSPECTED_PROPERTIES} properties`,
    }),
  rect: VidRect,
  parent: z
    .object({
      tag: z.string().min(1).max(MAX_TAG_LENGTH),
      display: InspectedText,
      flexDirection: InspectedText,
    })
    .nullable(),
  tokens: z
    .array(z.object({ name: InspectedText, value: InspectedText }))
    .max(MAX_INSPECTED_TOKENS)
    .optional(),
});
export type ElementInfo = z.infer<typeof ElementInfo>;

export const ElementInfoMessage = z.object({
  ...envelope,
  type: z.literal("elementInfo"),
  frameId: FrameId,
  seq: z.number(),
  info: ElementInfo.nullable(),
});
export type ElementInfoMessage = z.infer<typeof ElementInfoMessage>;

export const EscapeMessage = z.object({
  ...envelope,
  type: z.literal("escape"),
  frameId: FrameId,
});
export type EscapeMessage = z.infer<typeof EscapeMessage>;

export const SnapshotRepair = z.object({
  actionIndex: z.number().int().nonnegative(),
  proposedVid: z.string().min(1).max(MAX_VID_LENGTH),
});
export type SnapshotRepair = z.infer<typeof SnapshotRepair>;

const SnapshotRepairs = z.array(SnapshotRepair).max(MAX_SNAPSHOT_REPAIRS);

export const SnapshotReadyMessage = z.object({
  ...envelope,
  type: z.literal("snapshotReady"),
  frameId: FrameId,
  size: z.object({ width: z.number().nonnegative(), height: z.number().nonnegative() }),
  repairs: SnapshotRepairs,
});
export type SnapshotReadyMessage = z.infer<typeof SnapshotReadyMessage>;

export const SnapshotErrorMessage = z.object({
  ...envelope,
  type: z.literal("snapshotError"),
  frameId: FrameId,
  actionIndex: z.number().int().nonnegative().nullable(),
  reason: z.string().max(MAX_SNAPSHOT_REASON_LENGTH),
  repairs: SnapshotRepairs,
});
export type SnapshotErrorMessage = z.infer<typeof SnapshotErrorMessage>;

const RecordedFallback = z.strictObject({
  css: z.string().min(1).max(MAX_RECORDED_SELECTOR_LENGTH).optional(),
  text: z.string().min(1).max(MAX_RECORDED_FALLBACK_LENGTH).optional(),
  role: z.string().min(1).max(MAX_RECORDED_FALLBACK_LENGTH).optional(),
  name: z.string().min(1).max(MAX_RECORDED_FALLBACK_LENGTH).optional(),
});

/** A target as the recorder makes it: a vid with fallbacks, or fallbacks alone. */
const RecordedTarget = z.union([
  z.strictObject({ vid: Vid, fallback: RecordedFallback.optional() }),
  z.strictObject({
    fallback: RecordedFallback.refine(
      (fallback) =>
        fallback.css !== undefined || fallback.text !== undefined || fallback.role !== undefined,
    ),
  }),
]);

const RecordedModifiers = z.array(Modifier).max(4).optional();
const RecordedText = z.string().max(MAX_RECORDED_TEXT_LENGTH);
const Offset = z.number().int().min(-1e7).max(1e7);

/**
 * An action as the recorder makes it (05 · Recorder): only the kinds it records (never `eval`
 * nor an unknown type), with every text, value, list and fallback within the recorder's limits.
 * Frame messages are untrusted: the host keeps a recorded action only if it passes this schema,
 * and a recording only up to `MAX_RECORDING_BYTES`.
 */
export const RecordedAction = z.discriminatedUnion("t", [
  z.strictObject({
    t: z.literal("click"),
    target: RecordedTarget,
    button: z.literal("right").optional(),
    modifiers: RecordedModifiers,
    count: z.literal(2).optional(),
  }),
  z.strictObject({ t: z.literal("focus"), target: RecordedTarget }),
  z.strictObject({ t: z.literal("blur"), target: RecordedTarget }),
  z.strictObject({
    t: z.literal("type"),
    target: RecordedTarget,
    text: RecordedText,
    replace: z.literal(true),
  }),
  z.strictObject({
    t: z.literal("press"),
    key: z.string().min(1).max(MAX_RECORDED_KEY_LENGTH),
    modifiers: RecordedModifiers,
    target: RecordedTarget.optional(),
  }),
  z.strictObject({ t: z.literal("check"), target: RecordedTarget, checked: z.boolean() }),
  z.strictObject({
    t: z.literal("select"),
    target: RecordedTarget,
    values: z.array(RecordedText).max(MAX_RECORDED_VALUES),
  }),
  z.strictObject({ t: z.literal("setValue"), target: RecordedTarget, value: RecordedText }),
  z.strictObject({
    t: z.literal("scroll"),
    target: RecordedTarget.optional(),
    x: Offset,
    y: Offset,
  }),
  z.strictObject({ t: z.literal("submit"), target: RecordedTarget }),
]);
export type RecordedAction = z.infer<typeof RecordedAction>;

/** The action is unchecked here: the host validates it against `RecordedAction` before use. */
export const RecordedActionMessage = z.object({
  ...envelope,
  type: z.literal("recordedAction"),
  frameId: FrameId,
  index: z
    .number()
    .int()
    .nonnegative()
    .max(MAX_RECORDED_ACTIONS - 1),
  action: z.unknown(),
});
export type RecordedActionMessage = z.infer<typeof RecordedActionMessage>;

export const RecordingMessage = z.object({
  ...envelope,
  type: z.literal("recording"),
  frameId: FrameId,
  recording: z.boolean(),
  count: z.number().int().nonnegative().max(MAX_RECORDED_ACTIONS),
  truncated: z.boolean(),
});
export type RecordingMessage = z.infer<typeof RecordingMessage>;

const SmartElementSchema = z.strictObject({
  image: z
    .string()
    .max(128000)
    .regex(/^data:image\/(?:webp|png);base64,[A-Za-z0-9+/]+=*$/)
    .optional(),
  vid: z.string().regex(/^[a-z0-9]{8}$/),
  x: z.number().min(-100000).max(100000),
  y: z.number().min(-100000).max(100000),
  width: z.number().min(0.01).max(100000),
  height: z.number().min(0.01).max(100000),
  opacity: z.number().min(0).max(1),
  css: z.string().max(4096),
  text: z.string().max(4096),
});
export const FrameMessage = z.discriminatedUnion("type", [
  z.strictObject({
    ...envelope,
    type: z.literal("flow:elements"),
    frameId: FrameId,
    seq: z.number().int().nonnegative(),
    elements: z
      .array(SmartElementSchema)
      .max(400)
      .refine((items) => items.reduce((sum, item) => sum + (item.image?.length ?? 0), 0) <= 512000),
  }),
  z.strictObject({ ...envelope, type: z.literal("flow:miss"), frameId: FrameId }),
  z.strictObject({ ...envelope, type: z.literal("flow:ready"), frameId: FrameId }),
  z.strictObject({
    ...envelope,
    type: z.literal("flow:key"),
    frameId: FrameId,
    key: z.enum(["ArrowLeft", "Escape", "r"]),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("flow:trigger"),
    frameId: FrameId,
    flowId: z.string().regex(/^[A-Za-z0-9_-]{12}$/),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("flow:end"),
    frameId: FrameId,
    flowId: z.string().regex(/^[A-Za-z0-9_-]{12}$/),
  }),
  z.strictObject({
    ...envelope,
    type: z.literal("flow:linkWarning"),
    frameId: FrameId,
    vid: z
      .string()
      .regex(/^[0-9a-z]{8}$/)
      .nullable(),
  }),
  ReadyMessage,
  PongMessage,
  ErrorMessage,
  ErrorsSuppressedMessage,
  SizeMessage,
  RectsMessage,
  ThumbnailMessage,
  z.object({
    ...envelope,
    type: z.literal("commentTarget"),
    frameId: FrameId,
    seq: z.number().int(),
    vid: z.string().max(MAX_VID_LENGTH).nullable(),
    rect: VidRect.nullable(),
  }),
  ElementSelectedMessage,
  ElementInfoMessage,
  EscapeMessage,
  SnapshotReadyMessage,
  SnapshotErrorMessage,
  RecordedActionMessage,
  RecordingMessage,
]);
export type FrameMessage = z.infer<typeof FrameMessage>;

// The schemas and the runtime's types must describe the same messages.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const schemasMatchTypes: Same<FrameMessage, Types.FrameMessage> = true;
void schemasMatchTypes;

/** Builds a message for the frame `frameId`. */
export function hostMessage(frameId: string, body: Types.HostMessageBody): Types.HostMessage {
  return { channel: PROTOCOL_CHANNEL, v: PROTOCOL_VERSION, frameId, ...body };
}

/**
 * Sends a message to a frame. The target origin must be `*`: a sandboxed frame without
 * `allow-same-origin` has an opaque origin that no other value matches.
 */
export function postToFrame(target: Window, message: Types.HostMessage): void {
  target.postMessage(message, "*");
}

export interface FrameMessageFilter {
  /** `iframe.contentWindow` of the frame this listener belongs to. */
  source: MessageEventSource | null;
  /**
   * Frame id assigned in `init`. Assign a fresh one on every (re)load: the iframe window object
   * survives navigations, so the id is what tells a reloaded document from the previous one.
   */
  frameId: string;
}

/**
 * Returns the message if `event` comes from the expected frame and is a valid protocol message
 * for its frame id (`ready`, which precedes the id, is accepted from the expected source);
 * otherwise null, and the event must be ignored.
 */
export function readFrameMessage(
  event: Pick<MessageEvent, "data" | "source">,
  filter: FrameMessageFilter,
): FrameMessage | null {
  if (filter.source === null || event.source !== filter.source) {
    return null;
  }
  const parsed = FrameMessage.safeParse(event.data);
  if (!parsed.success) {
    return null;
  }
  const message = parsed.data;
  if (message.type !== "ready" && message.frameId !== filter.frameId) {
    return null;
  }
  return message;
}
