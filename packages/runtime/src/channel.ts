import { isHostMessage, PROTOCOL_CHANNEL, PROTOCOL_VERSION } from "./messages";
import type { FrameMessage, FrameMessageBody, HostMessage, ReadyMessage } from "./messages";

/** Messages posted before `init` are kept until the host assigns the frame id. */
const MAX_PENDING = 100;

type HostMessageOf<T extends HostMessage["type"]> = Extract<HostMessage, { type: T }>;

export interface Channel {
  /** Sends a message to the host, or queues it until `init` arrives. */
  post(body: FrameMessageBody): void;
  /** Handles host messages of one type; only messages carrying the assigned frame id arrive. */
  on<T extends Exclude<HostMessage["type"], "init">>(
    type: T,
    handler: (message: HostMessageOf<T>) => void,
  ): void;
}

/**
 * The runtime end of the protocol. It only listens to its parent window: messages from the page
 * itself, from other frames or from any other source are ignored, and so is everything before an
 * `init` and everything carrying another frame id afterwards.
 */
export function createChannel(win: Window): Channel {
  // Captured now: page scripts may shadow `parent` later.
  const parent = win.parent;
  const handlers = new Map<string, (message: HostMessage) => void>();
  let frameId: string | null = null;
  let targetOrigin = "*";
  let pending: FrameMessageBody[] = [];

  const send = (message: FrameMessage): void => {
    if (message.type === "download") {
      parent.postMessage(message, targetOrigin, [message.data]);
    } else {
      parent.postMessage(message, targetOrigin);
    }
  };
  const sendBody = (id: string, body: FrameMessageBody): void => {
    send({ channel: PROTOCOL_CHANNEL, v: PROTOCOL_VERSION, frameId: id, ...body });
  };

  win.addEventListener("message", (event) => {
    if (parent === win || event.source !== parent || !isHostMessage(event.data)) {
      return;
    }
    const message = event.data;
    if (frameId === null) {
      if (message.type !== "init") {
        return;
      }
      frameId = message.frameId;
      // The parent is the host app: answer only to its origin. An opaque parent ("null") can
      // only be addressed with "*".
      targetOrigin = event.origin === "null" ? "*" : event.origin;
      event.stopImmediatePropagation();
      for (const body of pending) {
        sendBody(frameId, body);
      }
      pending = [];
      return;
    }
    if (message.frameId !== frameId || message.type === "init") {
      return;
    }
    // Protocol traffic is not meant for page scripts.
    event.stopImmediatePropagation();
    handlers.get(message.type)?.(message);
  });

  if (parent !== win) {
    const ready: ReadyMessage = {
      channel: PROTOCOL_CHANNEL,
      v: PROTOCOL_VERSION,
      type: "ready",
      frameId: null,
    };
    send(ready);
  }

  return {
    post(body) {
      if (frameId !== null) {
        sendBody(frameId, body);
      } else if (pending.length < MAX_PENDING) {
        pending.push(body);
      }
    },
    on(type, handler) {
      handlers.set(type, handler as (message: HostMessage) => void);
    },
  };
}
