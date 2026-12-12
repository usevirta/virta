import { OutgoingMessage } from "@hocuspocus/server";
import * as Y from "yjs";
import { CLOSE_FORBIDDEN, CLOSED_SOCKET } from "./access-revalidation";
import { discardQueuedMessages, replaceSocket } from "./hocuspocus-internals";
import { writeLog } from "./persistence";
import { accessReadOnly } from "./write-gate";
import type { ConnectionContext } from "./auth";
import type { Connection, Extension } from "@hocuspocus/server";

/**
 * Server-owned schema version (02 · Schema evolution).
 *
 * `meta.schemaVersion` sits in the editor-writable project document, but only the server's
 * load-time migration may change it: a client writing a bogus future version would make the
 * project unopenable, and a lower one would re-run or skip migrations. Every update a client sends
 * on a project document is inspected before it is applied (sync step 2 and updates), and one that
 * writes or deletes the key is rejected whole: the client gets the permission-denied message with
 * reason `schema_version_readonly` on that document, the connection is cut off (queued messages
 * dropped) and nothing of the update reaches the document, the other clients or the database.
 * The recorded `docs.schema_version` guards the load path as well (see `migrateDoc`).
 *
 * Detection without applying: a map entry either names its parent and key explicitly (a first
 * value), or is anchored to an item it was inserted next to (`origin` / `rightOrigin`) and joins
 * that item's key. So an update touches the key when one of its new items (structs the document
 * already has are skipped, as Yjs skips them) names `meta` / `schemaVersion`, is anchored to any
 * item that ever held the key, or deletes the current value. Older values are deleted already and
 * appear in every full delete set, so deleting them again is harmless and allowed.
 *
 * Cost: every update a writable connection sends on a project document is decoded once, with
 * O(1) range lookups per struct; messages are capped by `COLLAB_MAX_MESSAGE_BYTES`. There is no
 * cheaper sound pre-check: v1 structs carry no length, so even listing the clients an update
 * names means parsing every struct, and a scan of raw bytes is unsound (varints may be encoded
 * non-canonically). Decoding costs about as much as Yjs applying the same update.
 */

/** y-protocols sync message types that carry a document update. */
const SYNC_STEP_2 = 1;
const SYNC_UPDATE = 2;

const META = "meta";
const KEY = "schemaVersion";

/** Reason of the permission-denied message; the web client asks for a reload. */
export const SCHEMA_VERSION_DENIAL = "schema_version_readonly";

type Range = { start: number; end: number };

/** Clock ranges of every item that ever held the key (the current one and those it replaced). */
function protectedRanges(current: Y.Item | null): Map<number, Range[]> {
  const ranges = new Map<number, Range[]>();
  for (let item = current; item !== null; item = item.left) {
    const range = { start: item.id.clock, end: item.id.clock + item.length };
    const list = ranges.get(item.id.client);
    if (list) list.push(range);
    else ranges.set(item.id.client, [range]);
  }
  return ranges;
}

/** True when applying `update` to `doc` would write or delete `meta.schemaVersion`. */
export function touchesSchemaVersion(doc: Y.Doc, update: Uint8Array): boolean {
  const current = doc.getMap(META)._map.get(KEY) ?? null;
  const ranges = protectedRanges(current);

  const anchored = (id: Y.ID | null) =>
    id !== null &&
    (ranges.get(id.client) ?? []).some(({ start, end }) => id.clock >= start && id.clock < end);
  const { structs, ds } = Y.decodeUpdate(update);
  for (const struct of structs) {
    if (!(struct instanceof Y.Item)) continue;
    // Already integrated: applying the update skips it, so it changes nothing.
    if (struct.id.clock + struct.length <= Y.getState(doc.store, struct.id.client)) continue;
    // Decoded without a document, a root parent is its name.
    const parent: unknown = struct.parent;
    if (parent === META && struct.parentSub === KEY) return true;
    if (anchored(struct.origin) || anchored(struct.rightOrigin)) return true;
  }
  if (current === null || current.deleted) return false;
  const start = current.id.clock;
  const end = start + current.length;
  return (ds.clients.get(current.id.client) ?? []).some(
    (deleted) => deleted.clock < end && start < deleted.clock + deleted.len,
  );
}

/**
 * Refuses the message being processed (a read-only connection gets "not applied") and cuts the
 * document connection off like a revoked one (access-revalidation.ts): the client is told why,
 * queued messages are dropped and nothing more is sent on it.
 */
function cutOff(context: ConnectionContext, connection: Connection<ConnectionContext>): void {
  connection.readOnly = true;
  discardQueuedMessages(connection);
  const denied = new OutgoingMessage(connection.messageAddress)
    .writePermissionDenied(SCHEMA_VERSION_DENIAL)
    .toUint8Array();
  if (context.gate) context.gate.sendDirect(denied);
  else connection.send(denied);
  connection.close({ code: CLOSE_FORBIDDEN, reason: SCHEMA_VERSION_DENIAL });
  replaceSocket(connection, CLOSED_SOCKET);
  writeLog({
    level: "warn",
    message: "Refused a client update changing the schema version",
    docId: context.docId,
    actor:
      context.actor.kind === "user"
        ? context.actor.userId
        : context.actor.kind === "agent"
          ? `agent:${context.actor.agentSessionId}`
          : "service",
  });
}

/** Hocuspocus extension rejecting client updates that change the schema version. */
export const schemaVersionGuard: Extension<ConnectionContext> = {
  extensionName: "virta-schema-version-guard",
  beforeSync: ({ context, connection, document, type, payload }) => {
    // The access mode only: a write vetoed now may be accepted by the time it is applied.
    if (context.docKind !== "project" || accessReadOnly(connection)) return Promise.resolve();
    if (type !== SYNC_STEP_2 && type !== SYNC_UPDATE) return Promise.resolve();
    if (touchesSchemaVersion(document, payload)) cutOff(context, connection);
    return Promise.resolve();
  },
};
