import {
  Connection,
  Document,
  type ConnectionConfiguration,
  type Hocuspocus,
  type WebSocketLike,
} from "@hocuspocus/server";

/**
 * The private parts of @hocuspocus/server that access revocation relies on (pinned to an exact
 * version in package.json): a connection's queue of unprocessed messages, its socket, and the
 * per-address state of a socket's connections still being authenticated.
 *
 * Every accessor fails loudly when its target is missing, and `assertHocuspocusInternals` checks
 * them all at startup, so an upgrade that renames them stops the server instead of silently
 * weakening revocation.
 */

export class HocuspocusInternalsError extends Error {
  constructor(detail: string) {
    super(`Unsupported @hocuspocus/server internals: ${detail}`);
    this.name = "HocuspocusInternalsError";
  }
}

/** The per-socket connection Hocuspocus creates (not exported by the package). */
export type ClientConnection = ReturnType<Hocuspocus["handleConnection"]>;

function field(target: object, name: string): unknown {
  if (!Reflect.has(target, name)) throw new HocuspocusInternalsError(`no "${name}"`);
  return Reflect.get(target, name);
}

/** Drops the messages a connection has received but not processed yet. */
export function discardQueuedMessages(connection: Connection): void {
  const queue = field(connection, "messageQueue");
  if (!Array.isArray(queue)) throw new HocuspocusInternalsError('"messageQueue" is not an array');
  queue.length = 0;
}

/** Replaces the socket a connection sends on. */
export function replaceSocket(connection: Connection, socket: WebSocketLike): void {
  if (!(field(connection, "webSocket") instanceof Object)) {
    throw new HocuspocusInternalsError('"webSocket" is not an object');
  }
  connection.webSocket = socket;
  if (connection.webSocket !== socket) {
    throw new HocuspocusInternalsError('"webSocket" cannot be replaced');
  }
}

/**
 * The message address (`documentName`, or `documentName\0providerSession` for session-aware
 * providers) of the document connection being authenticated with `config`, from `onAuthenticate`.
 */
export function pendingAddress(client: ClientConnection, config: ConnectionConfiguration): string {
  const payloads = field(client, "hookPayloads");
  if (typeof payloads !== "object" || payloads === null) {
    throw new HocuspocusInternalsError('"hookPayloads" is not an object');
  }
  for (const [address, payload] of Object.entries(payloads)) {
    if (payload instanceof Object && Reflect.get(payload, "connectionConfig") === config) {
      return address;
    }
  }
  throw new HocuspocusInternalsError("no pending connection for this configuration");
}

/** Exercises every accessor on throwaway objects; throws `HocuspocusInternalsError` on mismatch. */
export function assertHocuspocusInternals<Context>(hocuspocus: Hocuspocus<Context>): void {
  const socket: WebSocketLike = { readyState: 1, send: () => undefined, close: () => undefined };
  const request = new Request("http://self-check.invalid/");
  const document = new Document("hocuspocus-internals-self-check");
  try {
    const connection = new Connection(socket, request, document, "self-check", {}, false);
    discardQueuedMessages(connection);
    replaceSocket(connection, socket);
  } finally {
    document.destroy();
  }
  const client = hocuspocus.handleConnection(socket, request);
  try {
    const payloads = field(client, "hookPayloads");
    if (typeof payloads !== "object" || payloads === null) {
      throw new HocuspocusInternalsError('"hookPayloads" is not an object');
    }
  } finally {
    client.handleClose();
  }
}
