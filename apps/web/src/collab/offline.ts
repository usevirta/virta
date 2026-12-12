import * as Y from "yjs";

// The root id is unique across workspaces. Never restore another account's replica.
export type Replica = { update: Uint8Array; readOnly: boolean; base?: Uint8Array };
export type Draft = { id: string; docId: string; update: Uint8Array };

// Invalidate outstanding writers synchronously, including queued saves on editor teardown.
const generations = new Map<string, number>();
let database: Promise<IDBDatabase> | undefined;
function open() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("virta-collab", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("replicas");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Cannot open IndexedDB"));
  });
  return database;
}

async function transaction<T>(run: (store: IDBObjectStore) => { result: T }) {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction("replicas", "readwrite");
    const request = run(tx.objectStore("replicas"));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error ?? new Error("Offline write aborted"));
  });
}

export function offlineStore(user: string, root: string, failed: () => void) {
  const generation = generations.get(user);
  const cleared = () => generation !== generations.get(user);
  const key = (kind: string, id: string) => [user, root, kind, id];
  const range = (kind: string) => IDBKeyRange.bound(key(kind, ""), key(kind, "\uffff"));
  const journal = () => IDBKeyRange.bound([user, root, "board", 0], [user, root, "board", 128]);
  const pendingIds = new Map<string, string>();

  function boardState(rows: Replica[]) {
    const last = rows.at(-1);
    if (!last) return;
    return { readOnly: last.readOnly, update: Y.mergeUpdates(rows.map((row) => row.update)) };
  }

  return {
    cleared,
    async load(id: string): Promise<Replica | undefined> {
      try {
        if (id === root)
          return boardState(await transaction<Replica[]>((s) => s.getAll(journal())));
        const prefix = key("pending", id);
        const pending = await transaction<(Replica & { writer: string }) | undefined>((s) =>
          s.get(IDBKeyRange.bound(prefix, [...prefix, []])),
        );
        if (pending) {
          pendingIds.set(id, pending.writer);
          return pending;
        }
        return await transaction<Replica | undefined>((s) => s.get(key("doc", id)));
      } catch {
        failed();
        return;
      }
    },
    save(id: string, value: Replica) {
      if (cleared()) return;
      void transaction<unknown>((s) => {
        if (id !== root) {
          // A second tab refreshing its clean replica must never erase our pending edits.
          const prefix = key("pending", id);
          const writer = pendingIds.get(id);
          if (value.base) {
            const next = writer ?? crypto.randomUUID();
            pendingIds.set(id, next);
            return s.put({ ...value, writer: next }, [...prefix, next]);
          }
          if (writer) {
            s.delete([...prefix, writer]);
            pendingIds.delete(id);
          }
          return s.put(value, key("doc", id));
        }
        // Append board deltas without re-encoding a large project on every pointer move.
        // Count and compact inside the same transaction so concurrent tabs cannot lose edits.
        const updates = journal();
        const count = s.count(updates);
        count.onsuccess = () => {
          if (count.result < 128) {
            s.put(value, [user, root, "board", count.result]);
            return;
          }
          const rows = s.getAll(updates) as IDBRequest<Replica[]>;
          rows.onsuccess = () => {
            const merged = boardState([...rows.result, value]);
            s.delete(updates);
            s.put(merged, [user, root, "board", 0]);
          };
        };
        return count;
      }).catch(failed);
    },
    pending: async () => {
      try {
        const keys = await transaction((s) => s.getAllKeys(range("pending")));
        return [
          ...new Set(
            keys.flatMap((k) => (Array.isArray(k) && typeof k[3] === "string" ? [k[3]] : [])),
          ),
        ];
      } catch {
        failed();
        return [];
      }
    },
    drafts: () =>
      transaction<Draft[]>((s) => s.getAll(range("branch"))).catch(() => {
        failed();
        return [];
      }),
    keep: (draft: Draft) => {
      if (cleared()) return;
      void transaction((s) => s.put(draft, key("branch", draft.id))).catch(failed);
    },
    discard: (id: string) => {
      if (cleared()) return;
      void transaction((s) => s.delete(key("branch", id))).catch(failed);
    },
  };
}
export type OfflineStore = ReturnType<typeof offlineStore>;

export async function clearOffline(user: string) {
  generations.set(user, (generations.get(user) ?? 0) + 1);
  if (typeof indexedDB === "undefined") return;
  await transaction((s) => s.delete(IDBKeyRange.bound([user], [user, []]))).catch(() => undefined);
}

export function draftStore(cache?: OfflineStore) {
  let items: Draft[] = [];
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  void cache?.drafts().then((saved) => {
    items = [...items, ...saved];
    notify();
  });
  return {
    getSnapshot: () => items,
    subscribe(this: void, listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    keep(docId: string, doc: Y.Doc) {
      const draft = { docId, id: crypto.randomUUID(), update: Y.encodeStateAsUpdate(doc) };
      items = [...items, draft];
      cache?.keep(draft);
      notify();
    },
    discard(id: string) {
      items = items.filter((item) => item.id !== id);
      cache?.discard(id);
      notify();
    },
  };
}
export type DraftStore = ReturnType<typeof draftStore>;
