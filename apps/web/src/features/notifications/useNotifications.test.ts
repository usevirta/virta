import {
  NOTIFICATIONS_UNAUTHENTICATED_CLOSE,
  type Notification,
} from "@virta/schema/notifications";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeApi, jsonResponse } from "../../test/fake-fetch";
import { createNotificationsStore, notificationsSocketUrl } from "./useNotifications";

const note = (id: string, readAt: string | null = null): Notification => ({
  id,
  kind: "test.kind",
  payload: {},
  readAt,
  createdAt: "2026-12-06T10:00:00.000Z",
});
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** A WebSocket stand-in: the test plays the server. */
class FakeSocket {
  static opened: FakeSocket[] = [];
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  closed = false;
  constructor(readonly url: string) {
    FakeSocket.opened.push(this);
  }
  send(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  drop(code = 1006) {
    this.onclose?.({ code });
  }
  close() {
    this.closed = true;
  }
}

function setup(listed: Notification[], unread: number) {
  const fake = fakeApi({
    "GET /notifications": jsonResponse({ items: listed, nextCursor: null, unread }),
    [`POST /notifications/${ID(1)}/read`]: jsonResponse(note(ID(1), "2026-12-06T10:05:00.000Z")),
    "POST /notifications/read-all": jsonResponse({ updated: 1 }),
  });
  const store = createNotificationsStore({
    api: fake.client,
    socketUrl: "ws://api.test/notifications/ws",
    WebSocket: FakeSocket as unknown as typeof WebSocket,
  });
  return { store, calls: fake.calls };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.opened = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe("notifications store", () => {
  it("lists once the socket is registered, then applies pushes and read events", async () => {
    const { store, calls } = setup([note(ID(1)), note(ID(2), "2026-12-06T10:01:00.000Z")], 1);
    store.start();
    expect(calls).toEqual([]);
    const socket = FakeSocket.opened[0];
    socket?.send({ type: "ready" });
    await flush();
    expect(store.getSnapshot()).toMatchObject({ status: "ready", unread: 1 });

    const live: string[] = [];
    store.onLive((n) => live.push(n.id));
    socket?.send({ type: "notification", notification: note(ID(3)) });
    expect(store.getSnapshot().items.map((n) => n.id)).toEqual([ID(3), ID(1), ID(2)]);
    expect(store.getSnapshot().unread).toBe(2);
    expect(live).toEqual([ID(3)]);

    // Replaced by id (an answered request), now read: counted once, not added.
    socket?.send({ type: "notification", notification: note(ID(3), "2026-12-06T10:02:00.000Z") });
    expect(store.getSnapshot().items).toHaveLength(3);
    expect(store.getSnapshot().unread).toBe(1);

    socket?.send({ type: "read", ids: null });
    expect(store.getSnapshot().unread).toBe(0);
    expect(store.getSnapshot().items.every((n) => n.readAt !== null)).toBe(true);
    // Garbage from the socket is ignored.
    socket?.send({ type: "bogus" });
    expect(store.getSnapshot().unread).toBe(0);
  });

  it("marks read optimistically and through the API", async () => {
    const { store, calls } = setup([note(ID(1))], 1);
    store.start();
    FakeSocket.opened[0]?.send({ type: "ready" });
    await flush();
    await store.markRead(ID(1));
    expect(store.getSnapshot().unread).toBe(0);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toContain(`POST /notifications/${ID(1)}/read`);
  });

  it("reconnects with backoff, but not after the server refused the session", async () => {
    const { store } = setup([], 0);
    store.start();
    FakeSocket.opened[0]?.drop();
    await vi.advanceTimersByTimeAsync(999);
    expect(FakeSocket.opened).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(FakeSocket.opened).toHaveLength(2);

    FakeSocket.opened[1]?.drop(NOTIFICATIONS_UNAUTHENTICATED_CLOSE);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.opened).toHaveLength(2);
    store.stop();
  });

  it("lists over REST when the socket never says ready", async () => {
    const { store, calls } = setup([note(ID(1))], 1);
    store.start();
    await vi.advanceTimersByTimeAsync(4999);
    expect(calls).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(store.getSnapshot()).toMatchObject({ status: "ready", unread: 1 });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(["GET /notifications"]);
    store.stop();
  });

  it("derives the socket URL from the API base", () => {
    const location = { protocol: "https:", host: "virta.example" };
    expect(notificationsSocketUrl({ url: (p) => `/api${p}` }, location)).toBe(
      "wss://virta.example/api/notifications/ws",
    );
    expect(notificationsSocketUrl({ url: (p) => `http://localhost:3101${p}` }, location)).toBe(
      "ws://localhost:3101/notifications/ws",
    );
  });
});
