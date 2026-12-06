import { IncomingMessage, type WebSocketLike } from "@hocuspocus/server";
import type { WebSocket } from "ws";

type Outgoing = Parameters<WebSocketLike["send"]>[0];

/**
 * Address of a Hocuspocus message: `documentName`, or `documentName\0providerSession` when several
 * providers share a document on one socket. Each address is one document connection.
 */
function addressOf(data: Outgoing): string | null {
  if (!(data instanceof Uint8Array)) return null;
  try {
    return new IncomingMessage(data).readVarString();
  } catch {
    return null;
  }
}

/**
 * Output gate of one WebSocket, handed to Hocuspocus in place of the socket (server.ts).
 *
 * Every message Hocuspocus sends for a document (authentication reply, sync, awareness, updates,
 * stateless) goes through `send`, keyed by its address, which identifies one document connection.
 * While the access of a document connection is being decided (access-revalidation.ts), its
 * messages are held and then either released in order or dropped; nothing else is delayed, not
 * even another provider's connection to the same document. Messages that must reach the
 * client whatever the gate's state (permission denied) use `sendDirect`.
 */
export class SocketGate implements WebSocketLike {
  /** Held messages per address, or `blocked` when they are dropped. */
  private readonly gated = new Map<string, Outgoing[] | "blocked">();

  constructor(private readonly socket: WebSocket) {}

  get readyState(): number {
    return this.socket.readyState;
  }

  send(data: Outgoing): void {
    if (this.gated.size > 0) {
      const address = addressOf(data);
      const gated = address === null ? undefined : this.gated.get(address);
      if (gated === "blocked") return;
      if (gated) {
        gated.push(data);
        return;
      }
    }
    this.socket.send(data);
  }

  /** Bypasses the gate. */
  sendDirect(data: Uint8Array): void {
    this.socket.send(data);
  }

  close(code?: number, reason?: string): void {
    this.socket.close(code, reason);
  }

  /** Buffers the connection's messages until `release` or `block`. */
  hold(address: string): void {
    if (!this.gated.has(address)) this.gated.set(address, []);
  }

  /** Sends the held messages in order and lets later ones through. */
  release(address: string): void {
    const gated = this.gated.get(address);
    if (gated === "blocked") return;
    this.gated.delete(address);
    for (const data of gated ?? []) this.socket.send(data);
  }

  /** Drops the held messages and every later one until `unblock`. */
  block(address: string): void {
    this.gated.set(address, "blocked");
  }

  /** Drops whatever is held or blocked and lets later messages through. */
  unblock(address: string): void {
    this.gated.delete(address);
  }
}
