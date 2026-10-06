/**
 * Host side of the frame protocol (`@virta/runtime/protocol`): zod schemas for messages coming
 * from frames and helpers to build messages for them. Importing it has no side effects and it is
 * never part of the runtime bundle.
 *
 * Frame messages are untrusted: page scripts run in the same window as the runtime and can post
 * anything to the parent, so a message passing these checks only proves it came from the expected
 * iframe. The host must treat its content as data about that frame and nothing more.
 */
import { z } from "zod";
import {
  MAX_ERROR_MESSAGE_LENGTH,
  MAX_ERROR_SOURCE_LENGTH,
  MAX_ERROR_STACK_LENGTH,
  MAX_FRAME_ID_LENGTH,
  MAX_RECTS,
  MAX_VID_LENGTH,
  PROTOCOL_CHANNEL,
  PROTOCOL_VERSION,
} from "./messages";
import type * as Types from "./messages";

export {
  MAX_ERROR_MESSAGE_LENGTH,
  MAX_ERROR_STACK_LENGTH,
  MAX_FRAME_ID_LENGTH,
  MAX_RECTS,
  MAX_VID_LENGTH,
  PROTOCOL_CHANNEL,
  PROTOCOL_VERSION,
} from "./messages";
export type {
  HostMessage,
  HostMessageBody,
  InitMessage,
  PingMessage,
  ReplaceSheetMessage,
  RequestRectsMessage,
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

export const FrameErrorKind = z.enum(["error", "unhandledrejection", "console"]);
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
  rects: z
    .record(z.string().min(1).max(MAX_VID_LENGTH), z.array(VidRect).min(1).max(MAX_RECTS))
    .refine(
      (rects) => Object.values(rects).reduce((count, list) => count + list.length, 0) <= MAX_RECTS,
      { message: `At most ${MAX_RECTS} rects` },
    ),
  truncated: z.boolean(),
});
export type RectsMessage = z.infer<typeof RectsMessage>;

export const FrameMessage = z.discriminatedUnion("type", [
  ReadyMessage,
  PongMessage,
  ErrorMessage,
  ErrorsSuppressedMessage,
  SizeMessage,
  RectsMessage,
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
