import { parseDocumentName } from "@virta/schema";
import { loadDocState, type Db } from "@virta/schema/db";
import * as Y from "yjs";
import { PERSISTED_COPY, writeLog } from "./persistence";
import type { Document, Extension } from "@hocuspocus/server";

/** LISTEN before accepting connections. Track documents before their initial database read so
 * a commit during load also reaches the holder. A subscription reconnect reconciles open docs. */
export async function libraryCopySync(db: Db) {
  const active = new Map<string, Document>();
  const pending = new Set<string>();
  const ready = new Set<string>();
  let stopped = false;
  let retry: NodeJS.Timeout | undefined;
  let release: (() => void) | undefined;

  async function sync(id: string) {
    const doc = active.get(id);
    if (!doc) return;
    if (!ready.has(id)) {
      pending.add(id);
      return;
    }
    const stored = await loadDocState(db, id);
    if (!stored || active.get(id) !== doc) return;
    const updates = stored.checkpoint ? [stored.checkpoint, ...stored.updates] : stored.updates;
    if (updates.length) Y.applyUpdate(doc, Y.mergeUpdates(updates), PERSISTED_COPY);
    if (stored.kind === "project")
      doc.broadcastStateless(JSON.stringify({ type: "project_event", event: { type: "resync" } }));
  }
  function refresh(id: string) {
    void sync(id).catch((error: unknown) => {
      writeLog({
        level: "warn",
        message: "Retrying live library copy",
        error: String(error),
        docId: id,
      });
      if (!stopped && active.has(id)) setTimeout(() => refresh(id), 1000).unref();
    });
  }
  async function listen() {
    const client = await db.$client.connect();
    if (stopped) {
      client.release();
      return;
    }
    let closed = false;
    release = () => {
      if (closed) return;
      closed = true;
      client.release(true);
    };
    const lost = () => {
      if (closed) return;
      release?.();
      if (!stopped) schedule();
    };
    client.on("error", lost);
    client.on("end", lost);
    client.on("notification", ({ payload }) => {
      if (payload) refresh(payload);
    });
    try {
      await client.query("LISTEN virta_library_copy");
    } catch (error) {
      release();
      throw error;
    }
    for (const id of active.keys()) refresh(id);
  }
  function schedule() {
    clearTimeout(retry);
    retry = setTimeout(() => {
      void listen().catch(() => {
        if (!stopped) schedule();
      });
    }, 1000);
  }
  await listen();
  const extension: Extension = {
    priority: 10000,
    onLoadDocument: ({ document, documentName }) => {
      const id = parseDocumentName(documentName);
      if (id) {
        active.set(id, document);
        ready.delete(id);
      }
      return Promise.resolve();
    },
    afterLoadDocument: async ({ documentName }) => {
      const id = parseDocumentName(documentName);
      if (id) {
        ready.add(id);
        if (pending.delete(id)) await sync(id);
      }
    },
    afterUnloadDocument: ({ documentName }) => {
      const id = parseDocumentName(documentName);
      if (id) {
        active.delete(id);
        ready.delete(id);
        pending.delete(id);
      }
      return Promise.resolve();
    },
  };
  return {
    extension,
    stop: () => {
      stopped = true;
      clearTimeout(retry);
      release?.();
    },
  };
}
