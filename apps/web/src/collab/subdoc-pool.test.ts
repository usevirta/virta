import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { INITIAL_SNAPSHOT, type CollabSnapshot, type DocConnection } from "./provider";
import { createSubdocPool, SUBDOC_GRACE_MS } from "./subdoc-pool";

const PAGE_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PAGE_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function fakeOpener() {
  const opened: string[] = [];
  const destroyed: string[] = [];
  const open = (docId: string): DocConnection => {
    opened.push(docId);
    return {
      doc: new Y.Doc(),
      getSnapshot: () => INITIAL_SNAPSHOT,
      subscribe: () => () => undefined,
      destroy: () => {
        destroyed.push(docId);
      },
    };
  };
  return { open, opened, destroyed };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("createSubdocPool", () => {
  it("opens nothing until a document is acquired", () => {
    const opener = fakeOpener();
    const pool = createSubdocPool(opener.open);
    expect(opener.opened).toEqual([]);
    expect(pool.openDocIds()).toEqual([]);
  });

  it("opens one connection per subdocument regardless of the number of consumers", () => {
    const opener = fakeOpener();
    const pool = createSubdocPool(opener.open);
    const frame = pool.acquire(PAGE_A);
    const editor = pool.acquire(PAGE_A);
    const other = pool.acquire(PAGE_B);
    expect(opener.opened).toEqual([PAGE_A, PAGE_B]);
    expect(frame.doc).toBe(editor.doc);
    expect(other.doc).not.toBe(frame.doc);
  });

  it("closes after the last release plus the grace period", () => {
    const opener = fakeOpener();
    const pool = createSubdocPool(opener.open, { graceMs: 1_000 });
    const frame = pool.acquire(PAGE_A);
    const editor = pool.acquire(PAGE_A);

    frame.release();
    vi.advanceTimersByTime(5_000);
    expect(opener.destroyed).toEqual([]);

    editor.release();
    vi.advanceTimersByTime(999);
    expect(opener.destroyed).toEqual([]);
    expect(pool.openDocIds()).toEqual([PAGE_A]);
    vi.advanceTimersByTime(1);
    expect(opener.destroyed).toEqual([PAGE_A]);
    expect(pool.openDocIds()).toEqual([]);
  });

  it("uses a ten second grace period by default", () => {
    const opener = fakeOpener();
    const pool = createSubdocPool(opener.open);
    pool.acquire(PAGE_A).release();
    vi.advanceTimersByTime(SUBDOC_GRACE_MS - 1);
    expect(opener.destroyed).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(opener.destroyed).toEqual([PAGE_A]);
    expect(SUBDOC_GRACE_MS).toBe(10_000);
  });

  it("keeps the connection when it is acquired again within the grace period", () => {
    const opener = fakeOpener();
    const pool = createSubdocPool(opener.open, { graceMs: 1_000 });
    const first = pool.acquire(PAGE_A);
    first.release();
    vi.advanceTimersByTime(500);
    const second = pool.acquire(PAGE_A);
    vi.advanceTimersByTime(10_000);
    expect(opener.opened).toEqual([PAGE_A]);
    expect(opener.destroyed).toEqual([]);
    expect(second.doc).toBe(first.doc);

    second.release();
    vi.advanceTimersByTime(1_000);
    expect(opener.destroyed).toEqual([PAGE_A]);
  });

  it("opens a fresh connection after the previous one closed", () => {
    const opener = fakeOpener();
    const pool = createSubdocPool(opener.open, { graceMs: 1_000 });
    const first = pool.acquire(PAGE_A);
    first.release();
    vi.advanceTimersByTime(1_000);
    const second = pool.acquire(PAGE_A);
    expect(opener.opened).toEqual([PAGE_A, PAGE_A]);
    expect(second.doc).not.toBe(first.doc);
  });

  it("ignores repeated releases of the same handle", () => {
    const opener = fakeOpener();
    const pool = createSubdocPool(opener.open, { graceMs: 1_000 });
    const frame = pool.acquire(PAGE_A);
    const editor = pool.acquire(PAGE_A);
    frame.release();
    frame.release();
    vi.advanceTimersByTime(1_000);
    expect(opener.destroyed).toEqual([]);

    editor.release();
    vi.advanceTimersByTime(1_000);
    expect(opener.destroyed).toEqual([PAGE_A]);

    // A stale handle does not touch a connection opened later for the same document.
    const again = pool.acquire(PAGE_A);
    editor.release();
    vi.advanceTimersByTime(1_000);
    expect(opener.destroyed).toEqual([PAGE_A]);
    again.release();
  });

  it("closes everything on destroy, including documents in their grace period", () => {
    const opener = fakeOpener();
    const pool = createSubdocPool(opener.open, { graceMs: 1_000 });
    const held = pool.acquire(PAGE_A);
    pool.acquire(PAGE_B).release();
    pool.destroy();
    expect(opener.destroyed.sort()).toEqual([PAGE_A, PAGE_B]);
    expect(pool.openDocIds()).toEqual([]);

    held.release();
    vi.advanceTimersByTime(1_000);
    expect(opener.destroyed).toHaveLength(2);
    expect(() => pool.acquire(PAGE_A)).toThrow();
  });

  it("reopens a subdocument whose local edits the server rejected and reports the discard", () => {
    const listeners = new Map<number, () => void>();
    const snapshots: CollabSnapshot[] = [];
    let opened = 0;
    const destroyed: number[] = [];
    const open = (): DocConnection => {
      const index = opened++;
      snapshots[index] = { ...INITIAL_SNAPSHOT, status: "synced", openable: true };
      return {
        doc: new Y.Doc(),
        getSnapshot: () => snapshots[index] ?? INITIAL_SNAPSHOT,
        subscribe: (listener) => {
          listeners.set(index, listener);
          return () => {
            listeners.delete(index);
          };
        },
        destroy: () => {
          destroyed.push(index);
        },
      };
    };
    const pool = createSubdocPool(open);
    const discarded: string[] = [];
    pool.onDiscard((docId) => discarded.push(docId));
    const frame = pool.acquire(PAGE_A);
    const editor = pool.acquire(PAGE_A);
    const before = frame.doc;
    const notified = vi.fn();
    frame.connection.subscribe(notified);

    // The server answered an update with "not applied": the local document diverged.
    snapshots[0] = { ...(snapshots[0] ?? INITIAL_SNAPSHOT), status: "syncing", rejected: true };
    listeners.get(0)?.();

    expect(opened).toBe(2);
    expect(destroyed).toEqual([0]);
    expect(discarded).toEqual([PAGE_A]);
    expect(notified).toHaveBeenCalled();
    expect(frame.doc).not.toBe(before);
    expect(editor.doc).toBe(frame.doc);
    expect(frame.connection.getSnapshot()).toMatchObject({ status: "synced", rejected: false });
    expect(pool.openDocIds()).toEqual([PAGE_A]);

    // The reopened connection keeps the claims: releasing both closes it after the grace.
    frame.release();
    editor.release();
    vi.advanceTimersByTime(SUBDOC_GRACE_MS);
    expect(destroyed).toEqual([0, 1]);
  });
});
