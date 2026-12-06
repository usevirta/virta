import { IncomingMessage, MessageType, OutgoingMessage } from "@hocuspocus/server";

const SYNC_MESSAGES = new Set<number>([MessageType.Sync, MessageType.SyncReply]);
/** y-protocols sync message types carrying document content from the client. */
export const SYNC_STEP_2 = 1;
export const SYNC_UPDATE = 2;

/**
 * The address (`documentName`, or `documentName\0providerSession`) of a Hocuspocus message that
 * carries document updates from a client (sync step 2 or update); null for any other message.
 */
export function updateAddress(data: Uint8Array): string | null {
  try {
    const message = new IncomingMessage(data);
    const address = message.readVarString();
    const type = message.readVarUint();
    if (!SYNC_MESSAGES.has(type)) return null;
    const syncType = message.readVarUint();
    return syncType === SYNC_STEP_2 || syncType === SYNC_UPDATE ? address : null;
  } catch {
    return null;
  }
}

/** The document a message address belongs to. */
export function addressedDocument(address: string): string {
  const end = address.indexOf("\0");
  return end === -1 ? address : address.slice(0, end);
}

/** A stateless message, as `Connection.sendStateless` sends it. */
export function statelessFrame(address: string, payload: string): Uint8Array {
  return new OutgoingMessage(address).writeStateless(payload).toUint8Array();
}

/** What Hocuspocus answers to an update it did not apply ("not applied" sync status). */
export function notApplied(address: string): Uint8Array {
  return new OutgoingMessage(address).writeSyncStatus(false).toUint8Array();
}
