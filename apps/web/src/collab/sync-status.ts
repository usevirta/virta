import { CollabPersistenceMessage } from "@virta/schema";
import { CollabAccessMessage } from "@virta/schema/locks";

/** Hocuspocus message type of the server's answer to every update it receives. */
const SYNC_STATUS = 8;

type Cursor = { bytes: Uint8Array; at: number };

function readVarUint(cursor: Cursor): number | null {
  let value = 0;
  let shift = 0;
  while (cursor.at < cursor.bytes.length && shift < 35) {
    const byte = cursor.bytes[cursor.at++] ?? 0;
    value += (byte & 0x7f) * 2 ** shift;
    if (byte < 0x80) return value;
    shift += 7;
  }
  return null;
}

/**
 * Reads a Hocuspocus message (routing key, message type, payload) and tells whether it is a sync
 * status saying the server did NOT apply an update this connection sent. Hocuspocus answers a
 * rejected update with status 0 and the provider ignores it, so the update stays counted as
 * unsynced forever: the local document has diverged from the server.
 */
export function isRejectedUpdate(data: unknown): boolean {
  const bytes =
    data instanceof Uint8Array ? data : data instanceof ArrayBuffer ? new Uint8Array(data) : null;
  if (bytes === null) return false;
  const cursor: Cursor = { bytes, at: 0 };
  const keyLength = readVarUint(cursor);
  if (keyLength === null) return false;
  cursor.at += keyLength;
  if (readVarUint(cursor) !== SYNC_STATUS) return false;
  // A lib0 varint: 1 means applied; anything else (0) means rejected.
  const status = bytes[cursor.at];
  return status !== undefined && status !== 1;
}

/** Parses the collab server's access message; anything else is not one. */
export function parseAccessMessage(payload: string): CollabAccessMessage | null {
  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch {
    return null;
  }
  const parsed = CollabAccessMessage.safeParse(json);
  return parsed.success ? parsed.data : null;
}

/** Parses the collab server's persistence message; anything else is not one. */
export function parsePersistenceMessage(payload: string): CollabPersistenceMessage | null {
  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch {
    return null;
  }
  const parsed = CollabPersistenceMessage.safeParse(json);
  return parsed.success ? parsed.data : null;
}
