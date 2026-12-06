import {
  NOTIFICATIONS_SOCKET_PATH,
  NOTIFICATIONS_UNAUTHENTICATED_CLOSE,
  Notification,
  NotificationPage,
  NotificationSocketMessage,
} from "@virta/schema/notifications";
import { createContext, useContext, useSyncExternalStore } from "react";
import { z } from "zod";
import type { ApiClient } from "../../app/api-client";

export type NotificationsState = {
  /** `idle` before the first list, `error` when it failed (the socket keeps retrying). */
  status: "idle" | "ready" | "error";
  /** Newest first. */
  items: readonly Notification[];
  unread: number;
  /** More (older) notifications can be loaded. */
  hasMore: boolean;
};

export type NotificationsStore = {
  getSnapshot: () => NotificationsState;
  subscribe: (listener: () => void) => () => void;
  /** Opens the socket (and lists once it is registered); reconnects until `stop`. */
  start: () => void;
  stop: () => void;
  refresh: () => Promise<void>;
  loadMore: () => Promise<void>;
  markRead: (id: string) => Promise<void>;
  markAllRead: () => Promise<void>;
  /** Notifications pushed while connected, new or updated (not the listed ones). */
  onLive: (listener: (notification: Notification) => void) => () => void;
};

export type NotificationsOptions = {
  api: ApiClient;
  /** WebSocket URL of the gateway; see `notificationsSocketUrl`. */
  socketUrl: string;
  /** Override in tests. */
  WebSocket?: typeof WebSocket;
  /** First reconnect delay; doubles up to `maxReconnectMs`. */
  reconnectMs?: number;
  maxReconnectMs?: number;
  pageSize?: number;
  /** Lists over REST anyway when the socket has not said `ready` by then (gateway unreachable). */
  readyTimeoutMs?: number;
};

const INITIAL: NotificationsState = { status: "idle", items: [], unread: 0, hasMore: false };
const Updated = z.object({ updated: z.number() });

/** The gateway's URL next to the API: `ws(s)://` for an absolute API URL or the page's host. */
export function notificationsSocketUrl(
  api: Pick<ApiClient, "url">,
  location: { protocol: string; host: string },
): string {
  const url = api.url(NOTIFICATIONS_SOCKET_PATH);
  if (url.startsWith("/")) {
    return `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}${url}`;
  }
  return url.replace(/^http/, "ws");
}

/**
 * The signed-in user's notifications: the list from REST, kept live by the gateway socket. One
 * store per session, shared by the bell, the drawer and whoever reacts to live events (locks).
 */
export function createNotificationsStore({
  api,
  socketUrl,
  WebSocket: Socket = globalThis.WebSocket,
  reconnectMs = 1000,
  maxReconnectMs = 30_000,
  pageSize = 30,
  readyTimeoutMs = 5000,
}: NotificationsOptions): NotificationsStore {
  const listeners = new Set<() => void>();
  const live = new Set<(notification: Notification) => void>();
  let state = INITIAL;
  let cursor: string | null = null;
  let socket: WebSocket | null = null;
  let running = false;
  let delay = reconnectMs;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let fallback: ReturnType<typeof setTimeout> | null = null;
  let listing = 0;

  const set = (next: Partial<NotificationsState>) => {
    state = { ...state, ...next };
    for (const listener of [...listeners]) listener();
  };

  /** Adds or replaces by id, newest first, keeping the unread count in step. */
  const upsert = (notification: Notification) => {
    const index = state.items.findIndex((n) => n.id === notification.id);
    const before = index === -1 ? null : state.items[index];
    const items =
      index === -1
        ? [notification, ...state.items]
        : state.items.map((n, i) => (i === index ? notification : n));
    const wasUnread = before !== null && before !== undefined && before.readAt === null;
    const isUnread = notification.readAt === null;
    set({ items, unread: Math.max(0, state.unread + Number(isUnread) - Number(wasUnread)) });
  };

  const markLocally = (ids: readonly string[] | null) => {
    const now = new Date().toISOString();
    let changed = 0;
    const items = state.items.map((n) => {
      if (n.readAt !== null || (ids !== null && !ids.includes(n.id))) return n;
      changed += 1;
      return { ...n, readAt: now };
    });
    set({ items, unread: ids === null ? 0 : Math.max(0, state.unread - changed) });
  };

  const refresh = async () => {
    const run = ++listing;
    try {
      const page = await api.json("GET", `/notifications?limit=${pageSize}`, NotificationPage);
      if (run !== listing) return;
      cursor = page.nextCursor;
      set({ status: "ready", items: page.items, unread: page.unread, hasMore: cursor !== null });
    } catch {
      if (run === listing && state.status === "idle") set({ status: "error" });
    }
  };

  const onMessage = (raw: unknown) => {
    if (typeof raw !== "string") return;
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return;
    }
    const parsed = NotificationSocketMessage.safeParse(json);
    if (!parsed.success) return;
    const message = parsed.data;
    if (message.type === "ready") {
      // Registered: from now on nothing is missed, so the list read now is complete.
      delay = reconnectMs;
      void refresh();
    } else if (message.type === "read") {
      markLocally(message.ids);
    } else {
      upsert(message.notification);
      for (const listener of [...live]) listener(message.notification);
    }
  };

  const connect = () => {
    if (!running || socket !== null) return;
    let opened: WebSocket;
    try {
      opened = new Socket(socketUrl);
    } catch {
      scheduleReconnect();
      return;
    }
    socket = opened;
    opened.onmessage = (event: MessageEvent) => {
      onMessage(event.data);
    };
    opened.onclose = (event: CloseEvent) => {
      if (socket !== opened) return;
      socket = null;
      // Signed out: retrying would only be refused again.
      if (event.code === NOTIFICATIONS_UNAUTHENTICATED_CLOSE) return;
      scheduleReconnect();
    };
  };

  const scheduleReconnect = () => {
    if (!running || timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      connect();
    }, delay);
    delay = Math.min(delay * 2, maxReconnectMs);
  };

  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start: () => {
      if (running) return;
      running = true;
      connect();
      fallback = setTimeout(() => {
        fallback = null;
        if (state.status === "idle") void refresh();
      }, readyTimeoutMs);
    },
    stop: () => {
      running = false;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      if (fallback !== null) clearTimeout(fallback);
      fallback = null;
      const current = socket;
      socket = null;
      current?.close();
    },
    refresh,
    loadMore: async () => {
      if (cursor === null) return;
      const page = await api.json(
        "GET",
        `/notifications?limit=${pageSize}&cursor=${encodeURIComponent(cursor)}`,
        NotificationPage,
      );
      cursor = page.nextCursor;
      const known = new Set(state.items.map((n) => n.id));
      set({
        items: [...state.items, ...page.items.filter((n) => !known.has(n.id))],
        unread: page.unread,
        hasMore: cursor !== null,
      });
    },
    markRead: async (id) => {
      markLocally([id]);
      try {
        await api.json("POST", `/notifications/${encodeURIComponent(id)}/read`, Notification);
      } catch {
        await refresh();
      }
    },
    markAllRead: async () => {
      markLocally(null);
      try {
        await api.json("POST", "/notifications/read-all", Updated);
      } catch {
        await refresh();
      }
    },
    onLive: (listener) => {
      live.add(listener);
      return () => {
        live.delete(listener);
      };
    },
  };
}

/** The session's notifications store; provided by the editor, null outside it. */
export const NotificationsContext = createContext<NotificationsStore | null>(null);

const NO_SUBSCRIPTION = () => () => undefined;
const INITIAL_SNAPSHOT = () => INITIAL;

/** The notifications state and its store (null without a provider). */
export function useNotifications(): {
  state: NotificationsState;
  store: NotificationsStore | null;
} {
  const store = useContext(NotificationsContext);
  const state = useSyncExternalStore(
    store?.subscribe ?? NO_SUBSCRIPTION,
    store?.getSnapshot ?? INITIAL_SNAPSHOT,
    store?.getSnapshot ?? INITIAL_SNAPSHOT,
  );
  return { state, store };
}
