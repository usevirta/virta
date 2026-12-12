import { WebSocketStatus } from "@hocuspocus/provider";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { connectionStatus, createCollabConnection, failureOf, resolveCollabUrl } from "./provider";
import { MAX_SYNC_FRAME_BYTES } from "./sync-frames";

describe("connectionStatus", () => {
  it.each([
    [WebSocketStatus.Disconnected, false, 0, "offline"],
    [WebSocketStatus.Disconnected, true, 0, "offline"],
    [WebSocketStatus.Disconnected, true, 3, "offline"],
    [WebSocketStatus.Connecting, false, 0, "connecting"],
    [WebSocketStatus.Connecting, true, 0, "connecting"],
    [WebSocketStatus.Connected, false, 0, "connecting"],
    [WebSocketStatus.Connected, true, 0, "synced"],
    [WebSocketStatus.Connected, true, 2, "syncing"],
  ] as const)("socket %s, synced %s, %i unsynced -> %s", (socket, synced, unsynced, expected) => {
    expect(
      connectionStatus({ socket, synced, unsyncedChanges: unsynced, saved: true, accepting: true }),
    ).toBe(expected);
  });

  const connected = { socket: WebSocketStatus.Connected, synced: true, unsyncedChanges: 0 };

  it("is synced only once the server has stored the edits", () => {
    expect(connectionStatus({ ...connected, saved: false, accepting: true })).toBe("syncing");
    expect(connectionStatus({ ...connected, saved: true, accepting: true })).toBe("synced");
  });

  it("is offline while the server refuses edits, whatever was stored", () => {
    expect(connectionStatus({ ...connected, saved: true, accepting: false })).toBe("offline");
    expect(
      connectionStatus({ ...connected, unsyncedChanges: 3, saved: false, accepting: false }),
    ).toBe("offline");
  });
});

describe("resolveCollabUrl", () => {
  const page = { protocol: "http:", host: "localhost:5180" };

  it.each([
    ["dev default", { DEV: true }, page, "ws://localhost:3102"],
    [
      "configured absolute URL",
      { DEV: true, VITE_COLLAB_URL: "wss://c.example.com" },
      page,
      "wss://c.example.com",
    ],
    ["blank value falls back", { DEV: true, VITE_COLLAB_URL: "  " }, page, "ws://localhost:3102"],
    [
      "proxy path over http",
      { DEV: false, VITE_COLLAB_URL: "/collab" },
      page,
      "ws://localhost:5180/collab",
    ],
    [
      "proxy path over https",
      { DEV: false, VITE_COLLAB_URL: "/collab" },
      { protocol: "https:", host: "virta.example.com" },
      "wss://virta.example.com/collab",
    ],
    ["production default is the proxy path", { DEV: false }, page, "ws://localhost:5180/collab"],
  ])("%s", (_label, env, location, expected) => {
    expect(resolveCollabUrl(env, location)).toBe(expected);
  });
});

describe("failureOf", () => {
  it.each([
    ["schema_unsupported", "unsupported"],
    ["schema_version_readonly", "unsupported"],
    ["load_failed", "failed"],
    ["forbidden", null],
    ["unauthenticated", null],
  ] as const)("%s -> %s", (reason, expected) => {
    expect(failureOf(reason)).toBe(expected);
  });
});

/** A WebSocket the test plays the collab server on. */
class FakeSocket extends EventTarget {
  static last: FakeSocket | null = null;
  readyState = 0;
  binaryType = "";
  readonly sent: Uint8Array[] = [];

  constructor(readonly url: string) {
    super();
    FakeSocket.last = this;
  }

  send(data: Uint8Array): void {
    this.sent.push(new Uint8Array(data));
  }

  close(): void {
    this.readyState = 3;
  }

  open(): void {
    this.readyState = 1;
    this.dispatchEvent(new Event("open"));
  }

  receive(data: Uint8Array): void {
    this.dispatchEvent(new MessageEvent("message", { data: data.slice().buffer }));
  }
}

function varUint(value: number): number[] {
  const out: number[] = [];
  let rest = value;
  while (rest > 0x7f) {
    out.push((rest % 0x80) | 0x80);
    rest = Math.floor(rest / 0x80);
  }
  out.push(rest);
  return out;
}

const varBytes = (bytes: Uint8Array) => [...varUint(bytes.byteLength), ...bytes];
const varString = (text: string) => varBytes(new TextEncoder().encode(text));

/** Hocuspocus messages from the server, and the parts of a client message. */
const server = {
  authenticated: (address: string) =>
    Uint8Array.from([...varString(address), 2, 2, ...varString("read-write")]),
  syncStep1: (address: string, stateVector: Uint8Array) =>
    Uint8Array.from([...varString(address), 0, 0, ...varBytes(stateVector)]),
  syncStep2: (address: string, update: Uint8Array) =>
    Uint8Array.from([...varString(address), 0, 1, ...varBytes(update)]),
  persistence: (address: string, saved: boolean, accepting: boolean) =>
    Uint8Array.from([
      ...varString(address),
      5,
      ...varString(JSON.stringify({ type: "persistence", saved, accepting })),
    ]),
  stateless: (address: string, payload: unknown) =>
    Uint8Array.from([...varString(address), 5, ...varString(JSON.stringify(payload))]),
  syncStatus: (address: string, applied: boolean) =>
    Uint8Array.from([...varString(address), 8, applied ? 1 : 0]),
};

/** The sync type and update of a client sync message, or null for any other message. */
function syncPayload(frame: Uint8Array): { syncType: number; update: Uint8Array } | null {
  let at = 0;
  const read = () => {
    let value = 0;
    let scale = 1;
    for (;;) {
      const byte = frame[at] ?? 0;
      at += 1;
      value += (byte & 0x7f) * scale;
      if (byte < 0x80) return value;
      scale *= 0x80;
    }
  };
  const addressLength = read();
  at += addressLength;
  if (read() !== 0) return null;
  const syncType = read();
  const length = read();
  return { syncType, update: frame.subarray(at, at + length) };
}

describe("createCollabConnection", () => {
  const docId = "7c1d2a52-6a0e-4c0b-9d5c-2f6f7b1c9e11";
  const address = `doc:${docId}`;

  async function connected() {
    const connection = createCollabConnection("ws://collab.test", docId, {
      WebSocketPolyfill: FakeSocket as unknown as typeof WebSocket,
    });
    await vi.waitFor(() => {
      expect(FakeSocket.last).not.toBeNull();
    });
    const socket = FakeSocket.last as FakeSocket;
    socket.open();
    await vi.waitFor(() => {
      expect(socket.sent.some((frame) => syncPayload(frame)?.syncType === 0)).toBe(true);
    });
    socket.receive(server.authenticated(address));
    socket.receive(server.syncStep2(address, Y.encodeStateAsUpdate(new Y.Doc())));
    // The server's own sync step 1, answered by the client and confirmed.
    socket.receive(server.syncStep1(address, Y.encodeStateVector(new Y.Doc())));
    socket.receive(server.syncStatus(address, true));
    socket.receive(server.persistence(address, true, true));
    return { connection, socket };
  }

  /** Sync step 2 and update messages sent since `from`, applied to `doc`. */
  function applySent(socket: FakeSocket, from: number, doc: Y.Doc): Uint8Array[] {
    const frames = socket.sent.slice(from).filter((frame) => {
      const payload = syncPayload(frame);
      return payload !== null && payload.syncType !== 0;
    });
    for (const frame of frames) Y.applyUpdate(doc, syncPayload(frame)?.update ?? new Uint8Array());
    return frames;
  }

  afterEach(() => {
    FakeSocket.last = null;
  });

  it("keeps edits the server refused while it could not store them and sends them again", async () => {
    const { connection, socket } = await connected();
    expect(connection.getSnapshot().status).toBe("synced");

    connection.doc.getText("body").insert(0, "kept");
    socket.receive(server.persistence(address, false, false));
    socket.receive(server.syncStatus(address, false));
    expect(connection.getSnapshot()).toMatchObject({ status: "offline", rejected: false });
    expect(connection.doc.getText("body").toJSON()).toBe("kept");

    const resumedAt = socket.sent.length;
    socket.receive(server.persistence(address, false, true));
    const step1 = socket.sent.slice(resumedAt).find((frame) => syncPayload(frame)?.syncType === 0);
    expect(step1).toBeDefined();
    // The server answers with what it has (nothing); the client sends what the server lacks.
    socket.receive(server.syncStep1(address, Y.encodeStateVector(new Y.Doc())));
    const copy = new Y.Doc();
    applySent(socket, resumedAt, copy);
    expect(copy.getText("body").toJSON()).toBe("kept");
    connection.destroy();
  });

  it("hands project events of the root document to its listeners, and a resync after re-authentication", async () => {
    const { connection, socket } = await connected();
    const received: unknown[] = [];
    const stop = connection.onProjectEvent?.((event) => received.push(event));
    const event = { type: "asset_aliases", aliases: ["logo"] };
    socket.receive(server.stateless(address, { type: "project_event", event }));
    socket.receive(server.stateless(address, { type: "project_event", event: { type: "x" } }));
    socket.receive(server.authenticated(address));
    expect(received).toEqual([event, { type: "resync" }]);
    // Other stateless messages keep their meaning.
    socket.receive(server.persistence(address, true, true));
    expect(connection.getSnapshot().status).toBe("synced");

    stop?.();
    socket.receive(server.stateless(address, { type: "project_event", event }));
    expect(received).toHaveLength(2);
    connection.destroy();
  });

  it("still reports an update refused while the server accepts edits as rejected", async () => {
    const { connection, socket } = await connected();
    connection.doc.getText("body").insert(0, "refused");
    socket.receive(server.syncStatus(address, false));
    expect(connection.getSnapshot().rejected).toBe(true);
    connection.destroy();
  });

  it("sends edits kept during a refusal again in frames within the limit", async () => {
    const { connection, socket } = await connected();
    socket.receive(server.persistence(address, false, false));
    // Edits made while the server refuses them, together far larger than one frame.
    const body = connection.doc.getText("body");
    for (let index = 0; index < 50; index += 1) {
      body.insert(body.length, "x".repeat(4000));
      socket.receive(server.syncStatus(address, false));
    }

    socket.receive(server.persistence(address, false, true));
    const from = socket.sent.length;
    socket.receive(server.syncStep1(address, Y.encodeStateVector(new Y.Doc())));
    const copy = new Y.Doc();
    const frames = applySent(socket, from, copy);
    expect(copy.getText("body").toJSON()).toBe(body.toJSON());
    expect(frames.length).toBeGreaterThan(1);
    for (const frame of frames) expect(frame.byteLength).toBeLessThanOrEqual(MAX_SYNC_FRAME_BYTES);

    // Edits stay unconfirmed until the server has confirmed every frame, and stored them.
    for (let frame = 1; frame < frames.length; frame += 1) {
      socket.receive(server.syncStatus(address, true));
    }
    expect(connection.getSnapshot().status).toBe("syncing");
    socket.receive(server.syncStatus(address, true));
    socket.receive(server.persistence(address, true, true));
    expect(connection.getSnapshot()).toMatchObject({ status: "synced", rejected: false });
    connection.destroy();
  });
});
