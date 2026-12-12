/** A WebSocket the test plays the collab server on. */
export class FakeSocket extends EventTarget {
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

  drop(): void {
    this.close();
    this.dispatchEvent(new CloseEvent("close", { code: 1006 }));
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
export const server = {
  authenticated: (address: string, scope = "read-write") =>
    Uint8Array.from([...varString(address), 2, 2, ...varString(scope)]),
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
export function syncPayload(frame: Uint8Array): { syncType: number; update: Uint8Array } | null {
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
