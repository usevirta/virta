import { thumbnailSize } from "@virta/runtime/protocol";
import { createContext, useContext, useEffect, useSyncExternalStore } from "react";
import type { FrameDocumentInput } from "./FrameHost";

/**
 * Client thumbnails of frames (03 · Rendering): images captured by the runtime while a frame is
 * live, shown in its place once it is unloaded. They are kept in memory and in IndexedDB, keyed
 * by page source hash, snapshot and viewport. A frame that is not live has no open page source,
 * so it shows the latest thumbnail stored for its page, snapshot and viewport (its slot).
 *
 * Thumbnails show project content, so they belong to the signed-in user: every slot carries the
 * user, workspace and project (`ThumbnailScope`), each user has a database of their own, and
 * `clearUser` drops a user's thumbnails on sign-out.
 *
 * Images are untrusted page content: only bounded WebP or PNG data URLs are accepted, when they
 * arrive and again when read back from IndexedDB (`thumbnailSize`), and they must only ever be
 * shown as images.
 */

/** Whose thumbnails these are: the signed-in user and the project open in the editor. */
export type ThumbnailScope = { userId: string; workspaceId: string; projectId: string };

/** What a frame shows: its page, snapshot (null for the default state) and viewport. */
export type ThumbnailSlot = ThumbnailScope & {
  pageId: string;
  snapshotId: string | null;
  viewport: { width: number; height: number | "auto" };
  /** The dataset shown, for template pages (03 · Template pages). */
  dataset?: string;
  /**
   * The token sheet and modes shown (`appearanceKey`): a token change invalidates the
   * thumbnails of every frame until it renders again.
   */
  appearance?: string;
};

/** A short hash (FNV-1a) of the token sheet and `<html>` attributes a frame shows. */
export function appearanceKey(css: string, attributes: Readonly<Record<string, string>>): string {
  const text = JSON.stringify([css, Object.entries(attributes).sort()]);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

/** Total length of the data URLs kept in memory; the least recently used go first. */
const MEMORY_BUDGET = 64 * 1024 * 1024;
/** Thumbnails kept in IndexedDB per user, and their total length; the oldest go first. */
const MAX_STORED = 500;
const DISK_BUDGET = 256 * 1024 * 1024;
const DB_PREFIX = "virta-thumbnails";
const DB_VERSION = 1;
const STORE = "thumbnails";

/** One stored thumbnail. */
type ThumbnailRecord = {
  /** `<slot key>/<source hash>`. */
  key: string;
  /** `slotKey` of the slot. */
  slot: string;
  image: string;
  /** Length of `image`, for the disk budget. */
  bytes: number;
  /** When it was captured (ms); the latest one of a slot is shown. */
  at: number;
};

const part = (value: string) => encodeURIComponent(value);
const userPrefix = (userId: string) => `${part(userId)}/`;

export const slotKey = (slot: ThumbnailSlot) =>
  [
    slot.userId,
    slot.workspaceId,
    slot.projectId,
    slot.pageId,
    slot.snapshotId ?? "",
    `${slot.viewport.width}x${slot.viewport.height}`,
    ...(slot.dataset === undefined ? [] : [`dataset:${slot.dataset}`]),
    ...(slot.appearance === undefined ? [] : [`tokens:${slot.appearance}`]),
  ]
    .map(part)
    .join("/");

/**
 * SHA-256 of everything a frame document is composed from, dataset, snapshot, components and
 * token sheet and attributes included, as hex.
 */
export async function sourceHash({
  source,
  meta,
  dataset,
  snapshot,
  components,
  iconRefs,
  tokensCss,
  tailwindCss,
  htmlAttributes,
}: FrameDocumentInput): Promise<string> {
  const text = JSON.stringify([
    source.html,
    source.css,
    source.managedCss,
    source.js,
    meta ?? null,
    ...(dataset ? [dataset] : []),
    ...(snapshot ? [["snapshot", snapshot]] : []),
    ...(iconRefs && Object.keys(iconRefs).length ? [["icons", iconRefs]] : []),
    ...(components?.length ? [["components", components]] : []),
    ...(tailwindCss ? [["tailwind", tailwindCss]] : []),
    ...(tokensCss ? [["tokens", tokensCss]] : []),
    ...(htmlAttributes && Object.keys(htmlAttributes).length > 0
      ? [["attributes", Object.entries(htmlAttributes).sort()]]
      : []),
  ]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export type ThumbnailCache = {
  /** Stores the image captured for `slot` while it showed `input`; invalid images are ignored. */
  put: (slot: ThumbnailSlot, input: FrameDocumentInput, image: string) => Promise<void>;
  /** The latest image of the slot held in memory, null when there is none (yet). */
  get: (slot: ThumbnailSlot) => string | null;
  /** Brings the latest stored image of the slot into memory, unless it is already there. */
  load: (slot: ThumbnailSlot) => Promise<void>;
  /** Keeps the slot's image in memory (it is on screen) until the returned function is called. */
  pin: (slot: ThumbnailSlot) => () => void;
  /**
   * Forgets every thumbnail of the user, in memory and on disk, also in the editor's other tabs
   * (sign-out). Reads and writes still running for the user are dropped.
   */
  clearUser: (userId: string) => Promise<void>;
  subscribe: (listener: () => void) => () => void;
};

export type ThumbnailCacheOptions = {
  /** IndexedDB factory; null keeps thumbnails in memory only. */
  indexedDB?: IDBFactory | null;
  /** Tells the editor's other tabs about cleared users (and hears theirs); off without IndexedDB. */
  broadcast?: boolean;
  /** Database names are `<prefix>:<user id>`. */
  dbPrefix?: string;
  memoryBudget?: number;
  maxStored?: number;
  diskBudget?: number;
};

const requestResult = <T>(request: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error("IndexedDB request failed"));
    };
  });

/**
 * Settles with the outcome of the transaction: a failed request first fires `error` while the
 * transaction's own error is still unset, so only `abort` decides, with the transaction's error
 * or else the one `requestError` saw (e.g. a `QuotaExceededError` of a `put`).
 */
const transactionDone = (
  transaction: IDBTransaction,
  requestError: () => DOMException | null = () => null,
) =>
  new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => {
      resolve();
    };
    transaction.onabort = () => {
      reject(transaction.error ?? requestError() ?? new Error("IndexedDB transaction aborted"));
    };
  });

function openDatabase(
  factory: IDBFactory,
  name: string,
  onClose: () => void,
): Promise<IDBDatabase> {
  const request = factory.open(name, DB_VERSION);
  request.onupgradeneeded = () => {
    const store = request.result.createObjectStore(STORE, { keyPath: "key" });
    store.createIndex("slot", ["slot", "at"]);
    store.createIndex("age", ["at", "bytes"]);
  };
  return requestResult(request).then((database) => {
    // Another tab clearing this user's thumbnails must not be blocked by this connection.
    database.onversionchange = () => {
      database.close();
      onClose();
    };
    return database;
  });
}

/**
 * Deletes the oldest records (except `keep`) until the store is within the limits `limitsFor`
 * gives for its current count and total length. Runs inside the caller's transaction.
 */
function prune(
  store: IDBObjectStore,
  limitsFor: (count: number, bytes: number) => { count: number; bytes: number },
  keep?: string,
): void {
  const entries: { key: IDBValidKey; bytes: number }[] = [];
  const cursor = store.index("age").openKeyCursor();
  cursor.onsuccess = () => {
    const current = cursor.result;
    if (current) {
      const [, bytes] = current.key as [number, number];
      entries.push({ key: current.primaryKey, bytes });
      current.continue();
      return;
    }
    let count = entries.length;
    let total = entries.reduce((sum, entry) => sum + entry.bytes, 0);
    const limits = limitsFor(count, total);
    for (const entry of entries) {
      if (count <= limits.count && total <= limits.bytes) break;
      if (entry.key === keep) continue;
      store.delete(entry.key);
      count -= 1;
      total -= entry.bytes;
    }
  };
}

const isQuotaError = (error: unknown) =>
  error instanceof DOMException && error.name === "QuotaExceededError";

/** A stored record as read back: anything but a valid record of `slot` is ignored. */
function readRecord(value: unknown, slot: string): string | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Partial<Record<keyof ThumbnailRecord, unknown>>;
  if (record.slot !== slot || typeof record.at !== "number") return null;
  return thumbnailSize(record.image) === null ? null : (record.image as string);
}

export function createThumbnailCache({
  indexedDB: factory = typeof window === "undefined" ? null : window.indexedDB,
  dbPrefix = DB_PREFIX,
  memoryBudget = MEMORY_BUDGET,
  maxStored = MAX_STORED,
  diskBudget = DISK_BUDGET,
  broadcast = factory !== null && typeof BroadcastChannel !== "undefined",
}: ThumbnailCacheOptions = {}): ThumbnailCache {
  /** Slot key → image, least recently used first. */
  const memory = new Map<string, string>();
  let memoryUsed = 0;
  /** Slot key → how many frames show it now; pinned images are never evicted. */
  const pins = new Map<string, number>();
  const listeners = new Set<() => void>();
  /** User id → their database. */
  const databases = new Map<string, Promise<IDBDatabase>>();
  /**
   * User id → how many times their thumbnails were cleared. Every operation notes it when it
   * starts and gives up after any wait that it changed in: nothing reads or writes a cleared user's
   * thumbnails back.
   */
  const generations = new Map<string, number>();
  const generation = (userId: string) => generations.get(userId) ?? 0;
  let lastAt = 0;
  let available = factory !== null;

  const dbName = (userId: string) => `${dbPrefix}:${part(userId)}`;

  /** The user's database, or null when IndexedDB is missing or failed: memory only from then on. */
  const db = async (userId: string): Promise<IDBDatabase | null> => {
    if (!factory || !available) return null;
    let database = databases.get(userId);
    if (!database) {
      const opening = openDatabase(factory, dbName(userId), () => {
        if (databases.get(userId) === opening) databases.delete(userId);
      });
      database = opening;
      databases.set(userId, opening);
    }
    try {
      return await database;
    } catch {
      available = false;
      return null;
    }
  };

  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  const forget = (key: string) => {
    const image = memory.get(key);
    if (image === undefined) return;
    memory.delete(key);
    memoryUsed -= image.length;
  };

  /** Drops the least recently used unpinned images (never `keep`) beyond the memory budget. */
  const evictMemory = (keep?: string) => {
    for (const key of [...memory.keys()]) {
      if (memoryUsed <= memoryBudget) return;
      if (key !== keep && !pins.has(key)) forget(key);
    }
  };

  const remember = (key: string, image: string) => {
    if (memory.get(key) === image) return;
    forget(key);
    memory.set(key, image);
    memoryUsed += image.length;
    evictMemory(key);
    notify();
  };

  const write = async (database: IDBDatabase, record: ThumbnailRecord) => {
    const transaction = database.transaction(STORE, "readwrite");
    let requestError: DOMException | null = null;
    const done = transactionDone(transaction, () => requestError);
    const store = transaction.objectStore(STORE);
    const request = store.put(record);
    request.onerror = () => {
      requestError = request.error;
    };
    prune(store, () => ({ count: maxStored, bytes: diskBudget }), record.key);
    await done;
  };

  /** Frees half of the stored thumbnails (by length) after the browser refused more. */
  const shrink = async (database: IDBDatabase) => {
    const transaction = database.transaction(STORE, "readwrite");
    const done = transactionDone(transaction);
    prune(transaction.objectStore(STORE), (count, bytes) => ({
      count: Math.floor(count / 2),
      bytes: Math.floor(bytes / 2),
    }));
    await done;
  };

  const persist = async (userId: string, record: ThumbnailRecord, since: number) => {
    const database = await db(userId);
    if (!database || generation(userId) !== since) return;
    try {
      await write(database, record);
    } catch (error) {
      if (!isQuotaError(error) || generation(userId) !== since) throw error;
      await shrink(database);
      await write(database, record);
    }
  };

  /** Forgets the user's thumbnails in memory and their database connection. */
  const forgetUser = async (userId: string) => {
    generations.set(userId, generation(userId) + 1);
    const prefix = userPrefix(userId);
    let changed = false;
    for (const key of [...memory.keys()]) {
      if (!key.startsWith(prefix)) continue;
      forget(key);
      changed = true;
    }
    if (changed) notify();
    const database = databases.get(userId);
    databases.delete(userId);
    try {
      (await database)?.close();
    } catch {
      // It never opened: nothing to close.
    }
  };

  const channel = broadcast ? new BroadcastChannel(dbPrefix) : null;
  if (channel) {
    channel.onmessage = (event: MessageEvent<unknown>) => {
      const data = event.data as { type?: unknown; userId?: unknown } | null;
      if (data?.type === "clear" && typeof data.userId === "string") {
        void forgetUser(data.userId);
      }
    };
  }

  return {
    async put(slot, input, image) {
      if (thumbnailSize(image) === null) return;
      // Strictly increasing, so the latest capture of a slot wins even within one millisecond.
      lastAt = Math.max(Date.now(), lastAt + 1);
      const at = lastAt;
      const key = slotKey(slot);
      const since = generation(slot.userId);
      remember(key, image);
      try {
        const hash = await sourceHash(input);
        if (generation(slot.userId) !== since) return;
        await persist(
          slot.userId,
          { key: `${key}/${hash}`, slot: key, image, bytes: image.length, at },
          since,
        );
      } catch {
        // Not persisted (quota, private mode): the thumbnail still lives in memory.
      }
    },
    get: (slot) => memory.get(slotKey(slot)) ?? null,
    async load(slot) {
      const key = slotKey(slot);
      const cached = memory.get(key);
      if (cached !== undefined) {
        // Most recently used last.
        memory.delete(key);
        memory.set(key, cached);
        return;
      }
      const since = generation(slot.userId);
      const database = await db(slot.userId);
      if (!database || generation(slot.userId) !== since) return;
      let value: unknown;
      try {
        const index = database.transaction(STORE).objectStore(STORE).index("slot");
        const range = IDBKeyRange.bound([key, -Infinity], [key, Infinity]);
        const cursor = await requestResult(index.openCursor(range, "prev"));
        value = cursor?.value;
      } catch {
        // An unreadable store is the same as an empty one.
        return;
      }
      const stored = readRecord(value, key);
      // Cleared meanwhile: what was read belongs to a closed session.
      if (generation(slot.userId) !== since) return;
      // A capture that arrived meanwhile is newer than anything stored.
      if (stored !== null && !memory.has(key)) remember(key, stored);
    },
    pin(slot) {
      const key = slotKey(slot);
      pins.set(key, (pins.get(key) ?? 0) + 1);
      return () => {
        const count = (pins.get(key) ?? 1) - 1;
        if (count > 0) pins.set(key, count);
        else pins.delete(key);
        evictMemory();
      };
    },
    async clearUser(userId) {
      await forgetUser(userId);
      channel?.postMessage({ type: "clear", userId });
      if (!factory) return;
      await new Promise<void>((resolve) => {
        const request = factory.deleteDatabase(dbName(userId));
        request.onsuccess =
          request.onerror =
          request.onblocked =
            () => {
              resolve();
            };
      });
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** The editor's thumbnail cache. */
export const thumbnailCache = createThumbnailCache();

/** Whose thumbnails frames show and capture; null (no signed-in user) disables thumbnails. */
export const ThumbnailScopeContext = createContext<ThumbnailScope | null>(null);

export const useThumbnailScope = () => useContext(ThumbnailScopeContext);

const NO_SUBSCRIPTION = () => () => undefined;

/**
 * The thumbnail of `slot` (null for none), loaded from IndexedDB when not in memory and kept in
 * memory while shown. Pass a slot only while the thumbnail is on screen.
 */
export function useFrameThumbnail(
  slot: ThumbnailSlot | null,
  cache: ThumbnailCache = thumbnailCache,
): string | null {
  useEffect(() => {
    if (slot === null) return;
    const unpin = cache.pin(slot);
    void cache.load(slot);
    return unpin;
  }, [cache, slot]);
  const read = () => (slot === null ? null : cache.get(slot));
  return useSyncExternalStore(slot === null ? NO_SUBSCRIPTION : cache.subscribe, read, read);
}
