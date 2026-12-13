import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";
import { Doc } from "yjs";
import { createPageLocks, HIDDEN_RELEASE_MS, LOCK_WATCH_MS } from "./page-locks";
import type { LockApi } from "./lock-api";
import type { LockHolder } from "@virta/schema/locks";

const PAGE_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PAGE_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ME = "11111111-1111-4111-8111-111111111111";

function fakeLockApi() {
  const calls: string[] = [];
  let tokens = 0;
  let listed: { objectId: string; holder: LockHolder }[] = [];
  const api: LockApi = {
    acquire: (objectId) => {
      tokens += 1;
      calls.push(`acquire ${objectId} -> t${tokens}`);
      return Promise.resolve({
        actorId: ME,
        actorKind: "user",
        actorName: "Gabry",
        since: "2026-10-06T10:00:00.000Z",
        token: `t${tokens}`,
      });
    },
    heartbeat: () => Promise.resolve(),
    release: (_objectId, token) => {
      calls.push(`release ${token}`);
      return Promise.resolve();
    },
    releaseOnUnload: (_objectId, token) => {
      calls.push(`unload ${token}`);
    },
    holder: () => Promise.resolve(null),
    list: () => {
      calls.push("list");
      return Promise.resolve(listed);
    },
  };
  return {
    api,
    calls,
    setListed: (next: { objectId: string; holder: LockHolder }[]) => {
      listed = next;
    },
  };
}

/** A document and window pair whose visibility the test controls. */
function fakeTab() {
  const target = new EventTarget() as EventTarget & { visibilityState: DocumentVisibilityState };
  target.visibilityState = "visible";
  const win = new EventTarget();
  return {
    target,
    window: win,
    hide: () => {
      target.visibilityState = "hidden";
      target.dispatchEvent(new Event("visibilitychange"));
    },
    show: () => {
      target.visibilityState = "visible";
      target.dispatchEvent(new Event("visibilitychange"));
    },
    pagehide: () => win.dispatchEvent(new Event("pagehide")),
    pageshow: () => win.dispatchEvent(new Event("pageshow")),
  };
}

function setup() {
  const fake = fakeLockApi();
  const tab = fakeTab();
  const locks = createPageLocks({
    api: fake.api,
    selfId: ME,
    target: tab.target,
    window: tab.window,
  });
  return { ...fake, tab, locks };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const MAYA: LockHolder = {
  actorId: "22222222-2222-4222-8222-222222222222",
  actorKind: "user",
  actorName: "Maya",
  since: "2026-10-06T10:00:00.000Z",
};

describe("createPageLocks", () => {
  it("reuses a pending acquisition across a transient unsubscribe", async () => {
    const { locks, calls } = setup();
    locks.start();
    locks.retain(PAGE_A).release();
    const next = locks.retain(PAGE_A);
    await flush();
    expect(next.lock.getSnapshot().status).toBe("held");
    expect(calls).toEqual([`acquire ${PAGE_A} -> t1`]);
    next.release();
    expect(calls.at(-1)).toBe("release t1");
    locks.stop();
  });

  it("polls the project once for every watched page and only while someone watches", async () => {
    const { locks, calls, setListed, tab } = setup();
    locks.start();
    setListed([{ objectId: PAGE_A, holder: MAYA }]);
    const a = locks.watch(PAGE_A);
    const b = locks.watch(PAGE_B);
    await flush();
    expect(calls).toEqual(["list"]);
    expect(a.lock.getSnapshot().holder).toMatchObject({ name: "Maya" });
    expect(b.lock.getSnapshot().holder).toBeNull();

    setListed([{ objectId: PAGE_B, holder: MAYA }]);
    await vi.advanceTimersByTimeAsync(LOCK_WATCH_MS);
    expect(calls).toEqual(["list", "list"]);
    expect(a.lock.getSnapshot().holder).toBeNull();
    expect(b.lock.getSnapshot().holder).toMatchObject({ name: "Maya" });

    tab.hide();
    await vi.advanceTimersByTimeAsync(LOCK_WATCH_MS * 3);
    expect(calls).toHaveLength(2);
    tab.show();
    await flush();
    expect(calls).toHaveLength(3);

    a.release();
    await vi.advanceTimersByTimeAsync(LOCK_WATCH_MS);
    expect(calls).toHaveLength(4);
    b.release();
    await vi.advanceTimersByTimeAsync(LOCK_WATCH_MS * 3);
    expect(calls).toHaveLength(4);
  });

  it("refreshes all watched holders on remote grants and releases, ignoring cursor updates", async () => {
    const viewer = setup();
    const editor = setup();
    const local = new Awareness(new Doc());
    const remote = new Awareness(new Doc());
    const detach = viewer.locks.connectAwareness(local);
    const disconnect = editor.locks.connectAwareness(remote);
    remote.on("change", () =>
      applyAwarenessUpdate(local, encodeAwarenessUpdate(remote, [remote.clientID]), null),
    );
    viewer.locks.start();
    editor.locks.start();
    const a = viewer.locks.watch(PAGE_A);
    const b = viewer.locks.watch(PAGE_B);
    await flush();
    viewer.setListed([{ objectId: PAGE_B, holder: MAYA }]);
    const edit = editor.locks.retain(PAGE_B);
    await vi.advanceTimersByTimeAsync(500);
    expect(b.lock.getSnapshot().holder?.name).toBe("Maya");
    expect(a.lock.getSnapshot().holder).toBeNull();
    remote.setLocalStateField("cursor", { x: 1, y: 2 });
    await vi.advanceTimersByTimeAsync(500);
    expect(viewer.calls).toEqual(["list", "list"]);
    viewer.setListed([]);
    edit.release();
    await vi.advanceTimersByTimeAsync(500);
    expect(b.lock.getSnapshot().holder).toBeNull();
    expect(viewer.calls).toEqual(["list", "list", "list"]);
    a.release();
    b.release();
    detach();
    disconnect();
    remote.doc.destroy();
    local.doc.destroy();
    editor.locks.stop();
    viewer.locks.stop();
  });

  it("holds nothing until started", async () => {
    const { locks, calls } = setup();
    const lease = locks.retain(PAGE_A);
    await flush();
    expect(calls).toEqual([]);
    locks.start();
    await flush();
    expect(calls).toEqual([`acquire ${PAGE_A} -> t1`]);
    expect(lease.lock.getSnapshot().status).toBe("held");
  });

  it("shares one lock per page between consumers and drops it with the last lease", async () => {
    const { locks, calls } = setup();
    locks.start();
    const editMode = locks.retain(PAGE_A);
    const codeEditor = locks.retain(PAGE_A);
    const badge = locks.watch(PAGE_A);
    const other = locks.retain(PAGE_B);
    await flush();
    expect(editMode.lock).toBe(codeEditor.lock);
    expect(editMode.lock).toBe(badge.lock);
    expect(other.lock).not.toBe(editMode.lock);
    expect(calls).toEqual([`acquire ${PAGE_A} -> t1`, "list", `acquire ${PAGE_B} -> t2`]);

    editMode.release();
    codeEditor.release();
    await flush();
    expect(calls).toContain("release t1");
    badge.release();
    // A new lease after the last one starts from a fresh lock.
    expect(locks.watch(PAGE_A).lock).not.toBe(editMode.lock);
  });

  it("releases after the tab stayed hidden for a minute and takes the lock back when shown", async () => {
    const { locks, calls, tab } = setup();
    locks.start();
    const lease = locks.retain(PAGE_A);
    await flush();

    tab.hide();
    await vi.advanceTimersByTimeAsync(HIDDEN_RELEASE_MS - 1);
    expect(calls).not.toContain("release t1");
    tab.show();
    tab.hide();
    await vi.advanceTimersByTimeAsync(HIDDEN_RELEASE_MS);
    expect(calls).toContain("release t1");
    expect(lease.lock.getSnapshot().status).toBe("idle");
    expect(HIDDEN_RELEASE_MS).toBe(60_000);

    tab.show();
    await flush();
    expect(lease.lock.getSnapshot().status).toBe("held");
    expect(calls.at(-1)).toBe(`acquire ${PAGE_A} -> t2`);
  });

  it("releases with keepalive on page unload and reacquires when restored from the cache", async () => {
    const { locks, calls, tab } = setup();
    locks.start();
    const lease = locks.retain(PAGE_A);
    await flush();
    tab.pagehide();
    expect(calls).toEqual([`acquire ${PAGE_A} -> t1`, "unload t1"]);
    tab.pageshow();
    await flush();
    expect(lease.lock.getSnapshot().status).toBe("held");
  });

  it("gives every lock up on stop and stops listening", async () => {
    const { locks, calls, tab } = setup();
    locks.start();
    locks.retain(PAGE_A);
    await flush();
    locks.stop();
    await flush();
    expect(calls).toEqual([`acquire ${PAGE_A} -> t1`, "release t1"]);
    tab.pagehide();
    expect(calls).toHaveLength(2);
  });

  it("takes a lock again only after its release went through", async () => {
    const fake = fakeLockApi();
    let finish = () => undefined as void;
    const slowRelease = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const locks = createPageLocks({
      api: {
        ...fake.api,
        release: async (objectId, token) => {
          await fake.api.release(objectId, token);
          await slowRelease;
        },
      },
      selfId: ME,
      target: fakeTab().target,
      window: fakeTab().window,
    });
    locks.start();
    const first = locks.retain(PAGE_A);
    await flush();
    first.release();
    const second = locks.retain(PAGE_A);
    await flush();
    expect(fake.calls).toEqual([`acquire ${PAGE_A} -> t1`, "release t1"]);
    finish();
    await flush();
    expect(fake.calls).toEqual([
      `acquire ${PAGE_A} -> t1`,
      "release t1",
      `acquire ${PAGE_A} -> t2`,
    ]);
    expect(second.lock.getSnapshot().status).toBe("held");
  });
});
