import {
  ComponentId,
  componentSourceDoc,
  componentSourceDocId,
  createComponentSourceDoc,
} from "@virta/schema";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../app/api-client";
import { applyVisualEdit, masterSource } from "../editor/visual/apply";
import { createPageLock, LOCK_HEARTBEAT_MS, LOCK_RETRY_MS } from "./page-lock";
import type { LockApi } from "./lock-api";
import type { LockGrant, LockHolder } from "@virta/schema/locks";

const OBJECT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ME = "11111111-1111-4111-8111-111111111111";
const MAYA = "22222222-2222-4222-8222-222222222222";
const SINCE = "2026-10-06T10:00:00.000Z";

const grant = (token: string): LockGrant => ({
  actorId: ME,
  actorKind: "user",
  actorName: "Gabry",
  since: SINCE,
  token,
});
const maya: LockHolder = { actorId: MAYA, actorKind: "user", actorName: "Maya", since: SINCE };
const locked = () => new ApiError("locked", 423, "Locked", { holder: "Maya", since: SINCE });
const conflict = () => new ApiError("conflict", 409, "Stale lock token");

/** A scripted lock API: every call is recorded; answers come from the queues or the defaults. */
function fakeLockApi() {
  const calls: string[] = [];
  const acquire: (() => Promise<LockGrant>)[] = [];
  const heartbeat: (() => Promise<void>)[] = [];
  let holder: LockHolder | null = null;
  let tokens = 0;
  const api: LockApi = {
    acquire: (objectId) => {
      calls.push(`acquire ${objectId}`);
      const next = acquire.shift();
      if (next) return next();
      tokens += 1;
      return Promise.resolve(grant(`t${tokens}`));
    },
    heartbeat: (_objectId, token) => {
      calls.push(`heartbeat ${token}`);
      return heartbeat.shift()?.() ?? Promise.resolve();
    },
    release: (_objectId, token) => {
      calls.push(`release ${token}`);
      return Promise.resolve();
    },
    releaseOnUnload: (_objectId, token) => {
      calls.push(`unload ${token}`);
    },
    holder: () => {
      calls.push("holder");
      return Promise.resolve(holder);
    },
    list: () => Promise.resolve([]),
  };
  return {
    api,
    calls,
    acquire,
    heartbeat,
    setHolder: (next: LockHolder | null) => {
      holder = next;
    },
  };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("createPageLock", () => {
  it("acquires for the first consumer and beats every 20 seconds while held", async () => {
    const fake = fakeLockApi();
    const lock = createPageLock({ api: fake.api, objectId: OBJECT, selfId: ME });
    expect(fake.calls).toEqual([]);

    lock.retain();
    expect(lock.getSnapshot().status).toBe("acquiring");
    await flush();
    expect(lock.getSnapshot()).toMatchObject({
      status: "held",
      holder: { name: "Gabry", mine: true },
    });

    await vi.advanceTimersByTimeAsync(LOCK_HEARTBEAT_MS - 1);
    expect(fake.calls).toEqual([`acquire ${OBJECT}`]);
    await vi.advanceTimersByTimeAsync(1);
    expect(fake.calls).toEqual([`acquire ${OBJECT}`, "heartbeat t1"]);
    await vi.advanceTimersByTimeAsync(LOCK_HEARTBEAT_MS * 2);
    expect(fake.calls.filter((call) => call.startsWith("heartbeat"))).toHaveLength(3);
    expect(LOCK_HEARTBEAT_MS).toBe(20_000);
  });

  it("acquires once for several consumers and releases when the last one leaves", async () => {
    const fake = fakeLockApi();
    const lock = createPageLock({ api: fake.api, objectId: OBJECT, selfId: ME });
    const editMode = lock.retain();
    const codeEditor = lock.retain();
    await flush();
    expect(fake.calls).toEqual([`acquire ${OBJECT}`]);

    editMode();
    editMode();
    await flush();
    expect(lock.getSnapshot().status).toBe("held");
    expect(fake.calls).not.toContain("release t1");

    codeEditor();
    await flush();
    expect(fake.calls).toContain("release t1");
    expect(lock.getSnapshot()).toEqual({ status: "idle", holder: null });

    // No more heartbeats once released.
    const count = fake.calls.length;
    await vi.advanceTimersByTimeAsync(LOCK_HEARTBEAT_MS * 3);
    expect(fake.calls).toHaveLength(count);
  });

  it("releases a grant that arrives after the consumer already left", async () => {
    const fake = fakeLockApi();
    const lock = createPageLock({ api: fake.api, objectId: OBJECT, selfId: ME });
    const release = lock.retain();
    release();
    await flush();
    expect(fake.calls).toEqual([`acquire ${OBJECT}`, "release t1"]);
    expect(lock.getSnapshot().status).toBe("idle");
  });

  it("re-acquires once when a heartbeat finds the grant stale", async () => {
    const fake = fakeLockApi();
    const lock = createPageLock({ api: fake.api, objectId: OBJECT, selfId: ME });
    lock.retain();
    await flush();
    fake.heartbeat.push(() => Promise.reject(conflict()));
    await vi.advanceTimersByTimeAsync(LOCK_HEARTBEAT_MS);
    expect(fake.calls).toEqual([`acquire ${OBJECT}`, "heartbeat t1", `acquire ${OBJECT}`]);
    expect(lock.getSnapshot().status).toBe("held");

    // The new grant is the one kept alive.
    await vi.advanceTimersByTimeAsync(LOCK_HEARTBEAT_MS);
    expect(fake.calls.at(-1)).toBe("heartbeat t2");
  });

  it("goes to locked when the re-acquire finds another holder", async () => {
    const fake = fakeLockApi();
    const lock = createPageLock({ api: fake.api, objectId: OBJECT, selfId: ME });
    lock.retain();
    await flush();
    fake.heartbeat.push(() => Promise.reject(conflict()));
    fake.acquire.push(() => Promise.reject(locked()));
    fake.setHolder(maya);
    await vi.advanceTimersByTimeAsync(LOCK_HEARTBEAT_MS);
    expect(lock.getSnapshot()).toMatchObject({ status: "locked", holder: { name: "Maya" } });
    expect(fake.calls.filter((call) => call.startsWith("acquire"))).toHaveLength(2);
  });

  it("keeps beating through a network failure", async () => {
    const fake = fakeLockApi();
    const lock = createPageLock({ api: fake.api, objectId: OBJECT, selfId: ME });
    lock.retain();
    await flush();
    fake.heartbeat.push(() => Promise.reject(new ApiError("network", 0, "offline")));
    await vi.advanceTimersByTimeAsync(LOCK_HEARTBEAT_MS * 2);
    expect(fake.calls).toEqual([`acquire ${OBJECT}`, "heartbeat t1", "heartbeat t1"]);
    expect(lock.getSnapshot().status).toBe("held");
  });

  it("exposes the holder on 423 and takes the lock once it is free", async () => {
    const fake = fakeLockApi();
    const lock = createPageLock({ api: fake.api, objectId: OBJECT, selfId: ME });
    fake.acquire.push(() => Promise.reject(locked()));
    fake.setHolder(maya);
    lock.retain();
    await flush();
    expect(lock.getSnapshot()).toMatchObject({
      status: "locked",
      holder: { name: "Maya", since: SINCE, actorId: MAYA, agent: false, mine: false },
    });

    await vi.advanceTimersByTimeAsync(LOCK_RETRY_MS);
    expect(lock.getSnapshot().status).toBe("locked");
    expect(fake.calls.filter((call) => call.startsWith("acquire"))).toHaveLength(1);

    fake.setHolder(null);
    await vi.advanceTimersByTimeAsync(LOCK_RETRY_MS);
    expect(lock.getSnapshot()).toMatchObject({ status: "held", holder: { mine: true } });
  });

  it("names the holder from the error alone when it cannot be read", async () => {
    const fake = fakeLockApi();
    fake.api.holder = () => Promise.reject(new ApiError("network", 0, "offline"));
    const lock = createPageLock({ api: fake.api, objectId: OBJECT, selfId: ME });
    fake.acquire.push(() => Promise.reject(locked()));
    lock.retain();
    await flush();
    expect(lock.getSnapshot()).toMatchObject({
      status: "locked",
      holder: { name: "Maya", actorId: null },
    });
  });

  it("does not retry when the role cannot edit", async () => {
    const fake = fakeLockApi();
    const lock = createPageLock({ api: fake.api, objectId: OBJECT, selfId: ME });
    fake.acquire.push(() => Promise.reject(new ApiError("forbidden", 403, "Forbidden")));
    lock.retain();
    await flush();
    await vi.advanceTimersByTimeAsync(LOCK_RETRY_MS * 5);
    expect(lock.getSnapshot()).toEqual({ status: "denied", holder: null });
    expect(fake.calls).toEqual([`acquire ${OBJECT}`]);
  });

  it("gives the lock up while suspended and takes it back afterwards", async () => {
    const fake = fakeLockApi();
    const lock = createPageLock({ api: fake.api, objectId: OBJECT, selfId: ME });
    lock.retain();
    await flush();
    lock.setSuspended("hidden", true);
    await flush();
    expect(fake.calls.at(-1)).toBe("release t1");
    expect(lock.getSnapshot().status).toBe("idle");

    lock.setSuspended("hidden", false);
    await flush();
    expect(lock.getSnapshot().status).toBe("held");
    expect(fake.calls.at(-1)).toBe(`acquire ${OBJECT}`);
  });

  it("releases with a keepalive request when the page unloads", async () => {
    const fake = fakeLockApi();
    const lock = createPageLock({ api: fake.api, objectId: OBJECT, selfId: ME });
    lock.retain();
    await flush();
    lock.setSuspended("unload", true);
    expect(fake.calls.at(-1)).toBe("unload t1");
    expect(fake.calls).not.toContain("release t1");
  });

  it("shows the holder a project poll reports on a page nobody here edits, without own requests", async () => {
    const fake = fakeLockApi();
    const lock = createPageLock({ api: fake.api, objectId: OBJECT, selfId: ME });
    const unwatch = lock.watch();
    lock.observe(maya);
    expect(lock.getSnapshot()).toMatchObject({ status: "idle", holder: { name: "Maya" } });
    lock.observe(null);
    expect(lock.getSnapshot()).toEqual({ status: "idle", holder: null });

    lock.retain();
    await flush();
    lock.observe(maya);
    expect(lock.getSnapshot()).toMatchObject({ status: "held", holder: { mine: true } });
    expect(fake.calls).toEqual([`acquire ${OBJECT}`]);

    unwatch();
    expect(lock.unused()).toBe(false);
  });

  it("releases on dispose and stops every timer", async () => {
    const fake = fakeLockApi();
    const lock = createPageLock({ api: fake.api, objectId: OBJECT, selfId: ME });
    lock.retain();
    lock.watch();
    await flush();
    lock.dispose();
    expect(fake.calls.at(-1)).toBe("release t1");
    const count = fake.calls.length;
    await vi.advanceTimersByTimeAsync(LOCK_HEARTBEAT_MS * 3);
    expect(fake.calls).toHaveLength(count);
  });
  it("allows only the master lock holder to edit the component template across two clients", async () => {
    const objectId = componentSourceDocId(OBJECT, ComponentId.parse("comp00000001"));
    const master = componentSourceDoc(
      createComponentSourceDoc({ template: '<b data-vid="r0000002">Hi</b>' }, "system"),
    );
    const { api } = fakeLockApi();
    let owner: LockHolder | null = null;
    const client = (actor: LockHolder) =>
      createPageLock({
        objectId,
        selfId: actor.actorId,
        api: {
          ...api,
          holder: () => Promise.resolve(owner),
          acquire: (id) => {
            expect(id).toBe(objectId);
            if (owner && owner.actorId !== actor.actorId) return Promise.reject(locked());
            owner = actor;
            return Promise.resolve({ ...actor, token: "token" });
          },
        },
      });
    const first = client(maya);
    const second = client(grant("other"));
    const edit = (lock: typeof first, text: string) =>
      applyVisualEdit(
        {
          source: masterSource(master),
          vid: "r0000002",
          breakpointId: "desktop",
          breakpoints: {
            breakpoints: [{ id: "desktop", width: 1280 }],
            defaultBreakpointId: "desktop",
          },
          canWrite: lock.getSnapshot().status === "held",
        },
        { type: "text", text },
      );
    first.retain();
    await flush();
    second.retain();
    await flush();
    expect(second.getSnapshot()).toMatchObject({ status: "locked", holder: { name: "Maya" } });
    expect(edit(first, "Pay").status).toBe("applied");
    expect(edit(second, "Overwrite").status).toBe("locked");
    expect(master.get("template")).toBe('<b data-vid="r0000002">Pay</b>');
    first.dispose();
    second.dispose();
  });

  it("does not immediately reclaim a force-released lock from the admin", async () => {
    const fake = fakeLockApi();
    const lock = createPageLock({ api: fake.api, objectId: OBJECT, selfId: ME });
    lock.retain();
    await flush();
    lock.recheck();
    await flush();
    expect(lock.getSnapshot().status).not.toBe("held");
    fake.setHolder(maya);
    await vi.advanceTimersByTimeAsync(LOCK_RETRY_MS);
    expect(lock.getSnapshot()).toMatchObject({ status: "locked", holder: { name: "Maya" } });
    lock.dispose();
  });

  it("rechecks after a hand-over: drops the grant without releasing and shows the new holder", async () => {
    const fake = fakeLockApi();
    const lock = createPageLock({ api: fake.api, objectId: OBJECT, selfId: ME });
    lock.retain();
    await flush();
    expect(lock.getSnapshot().status).toBe("held");

    // Accepted a control request: the server already gave the lock to Maya.
    fake.setHolder(maya);
    lock.recheck();
    expect(lock.getSnapshot().status).not.toBe("held");
    await flush();
    expect(lock.getSnapshot()).toMatchObject({ status: "locked", holder: { name: "Maya" } });
    expect(fake.calls.some((call) => call.startsWith("release"))).toBe(false);
    // No heartbeat with the old token any more; it keeps checking whether the page is free.
    await vi.advanceTimersByTimeAsync(LOCK_HEARTBEAT_MS);
    expect(fake.calls.filter((call) => call.startsWith("heartbeat"))).toEqual([]);
  });

  it("rechecks after being handed the lock: acquires at once instead of at the next retry", async () => {
    const fake = fakeLockApi();
    fake.acquire.push(() => Promise.reject(locked()));
    fake.setHolder(maya);
    const lock = createPageLock({ api: fake.api, objectId: OBJECT, selfId: ME });
    lock.retain();
    await flush();
    expect(lock.getSnapshot().status).toBe("locked");

    // Maya accepted: the lock is this user's on the server, the token comes from acquiring.
    fake.setHolder({ ...maya, actorId: ME, actorName: "Gabry" });
    lock.recheck();
    await flush();
    expect(lock.getSnapshot()).toMatchObject({ status: "held", holder: { mine: true } });
    expect(fake.calls.filter((call) => call.startsWith("acquire"))).toHaveLength(2);
    expect(LOCK_RETRY_MS).toBeGreaterThan(0);
  });
});
