import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { compactDoc, type CompactionStore } from "./compact-doc";
import type { StoredDoc } from "@virta/schema/db";

/** In-memory history of one document, with the same cut semantics as the Postgres store. */
function fakeStore(initial: { updates?: Uint8Array[]; checkpoint?: [bigint, Uint8Array] } = {}) {
  const updates = (initial.updates ?? []).map((update, i) => ({ id: BigInt(i + 1), update }));
  const checkpoints: { upto: bigint; state: Uint8Array }[] = initial.checkpoint
    ? [{ upto: initial.checkpoint[0], state: initial.checkpoint[1] }]
    : [];
  const calls: string[] = [];
  const store: CompactionStore = {
    latestUpdateId: (docId) => {
      calls.push(`latest:${docId}`);
      return Promise.resolve(updates.at(-1)?.id ?? null);
    },
    load: (_docId, maxUpdateId) => {
      const latest = checkpoints.at(-1);
      const after = latest?.upto ?? 0n;
      const rows = updates.filter((u) => u.id > after && u.id <= maxUpdateId);
      const stored: StoredDoc = {
        kind: "page",
        schemaVersion: 1,
        checkpoint: latest?.state ?? null,
        checkpointUptoUpdateId: after,
        updates: rows.map((r) => r.update),
        lastUpdateId: rows.at(-1)?.id ?? after,
      };
      return Promise.resolve(stored);
    },
    writeCheckpoint: (_docId, upto, state) => {
      checkpoints.push({ upto, state });
      return Promise.resolve();
    },
  };
  return { store, updates, checkpoints, calls };
}

function history(count: number): { updates: Uint8Array[]; doc: Y.Doc } {
  const doc = new Y.Doc();
  const updates: Uint8Array[] = [];
  doc.on("update", (update: Uint8Array) => updates.push(update));
  for (let i = 0; i < count; i++) doc.getMap("m").set(`k${i}`, i);
  return { updates, doc };
}

describe("compactDoc", () => {
  it("writes a checkpoint holding the full state up to the newest update", async () => {
    const { updates, doc } = history(5);
    const { store, checkpoints } = fakeStore({ updates });

    const result = await compactDoc(store, "doc-1");

    expect(result).toEqual({ status: "compacted", uptoUpdateId: 5n, updatesFolded: 5 });
    expect(checkpoints).toHaveLength(1);
    expect(checkpoints[0]?.upto).toBe(5n);
    const restored = new Y.Doc();
    Y.applyUpdate(restored, checkpoints[0]?.state ?? new Uint8Array());
    expect(restored.getMap("m").toJSON()).toEqual(doc.getMap("m").toJSON());
  });

  it("builds on the previous checkpoint and folds only the updates after it", async () => {
    const { updates, doc } = history(6);
    const base = new Y.Doc();
    Y.applyUpdate(base, Y.mergeUpdates(updates.slice(0, 3)));
    const { store, checkpoints } = fakeStore({
      updates,
      checkpoint: [3n, Y.encodeStateAsUpdate(base)],
    });

    const result = await compactDoc(store, "doc-1");

    expect(result).toEqual({ status: "compacted", uptoUpdateId: 6n, updatesFolded: 3 });
    const restored = new Y.Doc();
    Y.applyUpdate(restored, checkpoints.at(-1)?.state ?? new Uint8Array());
    expect(restored.getMap("m").toJSON()).toEqual(doc.getMap("m").toJSON());
  });

  it("is a no-op when the latest checkpoint already covers the newest update", async () => {
    const { updates, doc } = history(4);
    const { store, checkpoints } = fakeStore({
      updates,
      checkpoint: [4n, Y.encodeStateAsUpdate(doc)],
    });

    expect(await compactDoc(store, "doc-1")).toEqual({ status: "skipped", reason: "up-to-date" });
    expect(checkpoints).toHaveLength(1);
  });

  it("skips a document without updates", async () => {
    const { store, checkpoints } = fakeStore();
    expect(await compactDoc(store, "doc-1")).toEqual({ status: "skipped", reason: "no-updates" });
    expect(checkpoints).toHaveLength(0);
  });

  it("skips a document that no longer exists", async () => {
    const { store } = fakeStore({ updates: history(1).updates });
    store.load = () => Promise.resolve(null);
    expect(await compactDoc(store, "doc-1")).toEqual({ status: "skipped", reason: "doc-missing" });
  });

  it("cuts at the newest update seen at job start, ignoring later ones", async () => {
    const { updates } = history(5);
    const { store, checkpoints } = fakeStore({ updates });
    // An update arrives right after the cut was captured.
    store.latestUpdateId = () => Promise.resolve(3n);

    const result = await compactDoc(store, "doc-1");

    expect(result).toEqual({ status: "compacted", uptoUpdateId: 3n, updatesFolded: 3 });
    expect(checkpoints[0]?.upto).toBe(3n);
  });
});
