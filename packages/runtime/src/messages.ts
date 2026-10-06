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

export type HostMessage = InitMessage | PingMessage;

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

export type FrameErrorKind = "error" | "unhandledrejection" | "console";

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

export type FrameMessage = ReadyMessage | PongMessage | ErrorMessage | ErrorsSuppressedMessage;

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
