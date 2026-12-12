import { assetRefKey, type AssetReference, type AssetResolver } from "@virta/render/assets";
import { ASSET_ALIAS_PATTERN } from "@virta/schema/storage/keys";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { z } from "zod";
import type { ApiClient } from "../../app/api-client";

/** Largest batch the API signs in one request. */
export const ASSET_URL_BATCH = 200;
/** A URL is signed again this long before it expires. */
export const ASSET_URL_REFRESH_MARGIN_MS = 10 * 60 * 1000;
/** First retry after a pending answer or a failure; doubles up to `ASSET_URL_RETRY_MAX_MS`. */
export const ASSET_URL_RETRY_MS = 2000;
export const ASSET_URL_RETRY_MAX_MS = 60_000;
/** A signing request unanswered after this long counts as failed (and is retried). */
export const ASSET_URL_TIMEOUT_MS = 10_000;
/** Answers kept for references no frame uses any more, least recently used dropped first. */
export const ASSET_URL_RETAINED = 500;

const Entry = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ready"),
    assetId: z.string(),
    mime: z.string(),
    url: z.string(),
    expiresAt: z.string(),
  }),
  z.object({ status: z.literal("pending"), assetId: z.string() }),
  z.object({ status: z.literal("not_found") }),
  z.object({ status: z.literal("forbidden") }),
]);
export type AssetUrlEntry = z.infer<typeof Entry>;

/**
 * Answers by reference, read entry by entry into a map: a record schema would drop an alias named
 * `__proto__`.
 */
const Entries = z.unknown().transform((value, ctx) => {
  const entries = new Map<string, AssetUrlEntry>();
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    ctx.addIssue({ code: "custom", message: "Expected an object" });
    return z.NEVER;
  }
  for (const [key, raw] of Object.entries(value)) {
    const parsed = Entry.safeParse(raw);
    if (parsed.success) entries.set(key, parsed.data);
  }
  return entries;
});

export const AssetUrlsResponse = z.object({ ids: Entries, aliases: Entries });
export type AssetUrlsAnswer = z.infer<typeof AssetUrlsResponse>;

export type AssetUrlsRequest = { ids: string[]; aliases: string[] };
export type FetchAssetUrls = (request: AssetUrlsRequest) => Promise<AssetUrlsAnswer>;

/**
 * What is known about one reference. `ready` keeps its URL until `expiresAt` and is signed again
 * from `refreshAt`, later after each failed refresh (`failures`). `pending` and `error` are asked
 * again at `retryAt`. `invalid` references are never sent (not an id or alias the API accepts).
 */
type State =
  | { status: "ready"; url: string; expiresAt: number; refreshAt: number; failures: number }
  | { status: "pending" | "error"; retryAt: number; attempts: number }
  | { status: "not_found" | "forbidden" | "invalid" };

/**
 * Signed render origin URLs of one project's `asset://` references, shared by its frames
 * (09 · Storage). One store serves one user in one project of one workspace, so neither URLs nor
 * answers are ever reused across them. Each frame declares the references it uses (`use`) and
 * drops them when it goes (`release`): only used references are signed, retried and refreshed;
 * answers for unused ones are kept for reuse up to `ASSET_URL_RETAINED`.
 */
export type AssetUrlStore = {
  /**
   * The references `consumer` uses now, replacing what it used before. Asks for what they lack:
   * unknown ones, pending or failed ones due a retry, URLs due a refresh.
   */
  use(consumer: object, references: readonly AssetReference[]): void;
  /** `consumer` uses nothing any more. */
  release(consumer: object): void;
  /** Whether every reference has an answer, whatever it is: a frame then loads. */
  settled(references: readonly AssetReference[]): boolean;
  /** The signed URL of a ready reference while it is valid; undefined leaves it as written. */
  resolve: AssetResolver;
  /** Changes whenever the resolution of one of `references` does. */
  keyOf(references: readonly AssetReference[]): string;
  /**
   * Forgets answers (every alias by default) so they are asked again, dropping answers to requests
   * made before; an alias repoint reaches the frames this way.
   */
  invalidate(match?: (reference: AssetReference) => boolean): void;
  subscribe(listener: () => void): () => void;
  /** Resumes retries and refreshes after `stop`. */
  start(): void;
  /** Stops every timer; answers still arriving are kept. */
  stop(): void;
};

type StoreOptions = {
  fetchUrls: FetchAssetUrls;
  now?: () => number;
  timeoutMs?: number;
  retained?: number;
};

const isAlias = (reference: AssetReference) => reference.kind === "alias";
const AssetId = z.uuid();

/** What the signing endpoint accepts; anything else is settled here without a request. */
function isValid(reference: AssetReference): boolean {
  return reference.kind === "id"
    ? AssetId.safeParse(reference.id).success
    : ASSET_ALIAS_PATTERN.test(reference.alias);
}

function referenceOf(key: string): AssetReference {
  return key.startsWith("@") ? { kind: "alias", alias: key.slice(1) } : { kind: "id", id: key };
}

function retryDelay(attempts: number): number {
  return Math.min(ASSET_URL_RETRY_MS * 2 ** attempts, ASSET_URL_RETRY_MAX_MS);
}

function resolutionOf(state: State | undefined): string {
  if (!state) return "?";
  return state.status === "ready" ? state.url : state.status;
}

export function createAssetUrlStore({
  fetchUrls,
  now = Date.now,
  timeoutMs = ASSET_URL_TIMEOUT_MS,
  retained = ASSET_URL_RETAINED,
}: StoreOptions): AssetUrlStore {
  /** Answers by reference key, least recently used first. */
  const states = new Map<string, State>();
  /** Keys of the request each in-flight reference waits for; other answers are dropped. */
  const inflight = new Map<string, number>();
  const queued = new Set<string>();
  const consumers = new Map<object, Set<string>>();
  /** Consumers per key: only used references are signed, retried and refreshed. */
  const uses = new Map<string, number>();
  const listeners = new Set<() => void>();
  let requests = 0;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let wakeTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const notify = () => {
    for (const listener of [...listeners]) listener();
  };

  const used = (key: string) => (uses.get(key) ?? 0) > 0;

  /** Due a request at `at`: used, not in flight, and unknown, due a retry or a refresh. */
  const due = (key: string, at: number): boolean => {
    if (!used(key) || inflight.has(key)) return false;
    const state = states.get(key);
    if (!state) return true;
    if (state.status === "ready") return at >= state.refreshAt;
    if (state.status === "pending" || state.status === "error") return at >= state.retryAt;
    return false;
  };

  /** Drops the least recently used answers nobody uses beyond `retained`. */
  const prune = () => {
    if (states.size <= retained) return;
    for (const key of states.keys()) {
      if (states.size <= retained) break;
      if (!used(key) && !inflight.has(key)) states.delete(key);
    }
  };

  const touch = (key: string) => {
    const state = states.get(key);
    if (state === undefined) return;
    states.delete(key);
    states.set(key, state);
  };

  /** URLs past their expiry stop resolving; true when a used one did. */
  const expire = (at: number): boolean => {
    let changed = false;
    for (const [key, state] of states) {
      if (state.status !== "ready" || at < state.expiresAt) continue;
      states.set(key, { status: "error", attempts: state.failures, retryAt: at });
      changed ||= used(key);
    }
    return changed;
  };

  /**
   * Wakes up at the earliest deadline among used references not in flight (a retry or refresh),
   * and at the expiry of any URL still handed out.
   */
  const scheduleWake = () => {
    if (wakeTimer !== null) clearTimeout(wakeTimer);
    wakeTimer = null;
    if (stopped) return;
    let next = Infinity;
    for (const [key, state] of states) {
      if (state.status === "ready") next = Math.min(next, state.expiresAt);
      if (!used(key) || inflight.has(key)) continue;
      if (state.status === "ready") next = Math.min(next, state.refreshAt);
      else if (state.status === "pending" || state.status === "error") {
        next = Math.min(next, state.retryAt);
      }
    }
    if (next === Infinity) return;
    wakeTimer = setTimeout(
      () => {
        wakeTimer = null;
        const at = now();
        const expired = expire(at);
        for (const key of states.keys()) if (due(key, at)) queued.add(key);
        flush();
        scheduleWake();
        if (expired) notify();
      },
      Math.max(0, next - now()),
    );
  };

  const apply = (key: string, entry: AssetUrlEntry | undefined, at: number): boolean => {
    // A URL already expired (a clock ahead of the API's) is no answer: retried with backoff.
    if (entry?.status === "ready" && !(Date.parse(entry.expiresAt) > at)) return fail(key, at);
    const before = states.get(key);
    let next: State;
    if (!entry) {
      next = { status: "not_found" };
    } else if (entry.status === "ready") {
      const expiresAt = Date.parse(entry.expiresAt);
      // A refresh answered with the same expiry (short lifetimes round to the same hour) is
      // asked again later each time, like a failure; the expiry still wakes the store.
      const failures =
        before?.status === "ready" && before.expiresAt === expiresAt ? before.failures + 1 : 0;
      next = {
        status: "ready",
        url: entry.url,
        expiresAt,
        refreshAt: Math.max(
          at + retryDelay(Math.max(0, failures - 1)),
          expiresAt - ASSET_URL_REFRESH_MARGIN_MS,
        ),
        failures,
      };
    } else if (entry.status === "pending") {
      const attempts = before?.status === "pending" ? before.attempts + 1 : 0;
      next = { status: "pending", attempts, retryAt: at + retryDelay(attempts) };
    } else {
      next = { status: entry.status };
    }
    states.set(key, next);
    return resolutionOf(before) !== resolutionOf(next);
  };

  /** A failed request: a URL still valid stays in use, retried later each time. */
  const fail = (key: string, at: number): boolean => {
    const before = states.get(key);
    if (before?.status === "ready" && at < before.expiresAt) {
      const failures = before.failures + 1;
      states.set(key, { ...before, failures, refreshAt: at + retryDelay(failures - 1) });
      return false;
    }
    const attempts = before?.status === "error" ? before.attempts + 1 : 0;
    states.set(key, { status: "error", attempts, retryAt: at + retryDelay(attempts) });
    return resolutionOf(before) !== "error";
  };

  const send = (keys: string[]) => {
    const id = ++requests;
    for (const key of keys) inflight.set(key, id);
    const request: AssetUrlsRequest = { ids: [], aliases: [] };
    for (const key of keys) {
      if (key.startsWith("@")) request.aliases.push(key.slice(1));
      else request.ids.push(key);
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error("Asset URL request timed out"));
      }, timeoutMs);
    });
    const settle = (answer: AssetUrlsAnswer | null) => {
      if (timer !== null) clearTimeout(timer);
      const at = now();
      let changed = false;
      for (const key of keys) {
        // Invalidated (or asked again) since: this answer is stale.
        if (inflight.get(key) !== id) continue;
        inflight.delete(key);
        if (answer === null) {
          changed = fail(key, at) || changed;
        } else {
          const entry = key.startsWith("@")
            ? answer.aliases.get(key.slice(1))
            : answer.ids.get(key);
          changed = apply(key, entry, at) || changed;
        }
      }
      prune();
      scheduleWake();
      if (changed) notify();
    };
    Promise.race([fetchUrls(request), timeout]).then(settle, () => {
      settle(null);
    });
  };

  function flush() {
    if (flushTimer !== null) clearTimeout(flushTimer);
    flushTimer = null;
    if (stopped) return;
    const keys = [...queued].filter((key) => used(key) && !inflight.has(key));
    queued.clear();
    for (let i = 0; i < keys.length; i += ASSET_URL_BATCH) {
      send(keys.slice(i, i + ASSET_URL_BATCH));
    }
  }

  const release = (consumer: object) => {
    const previous = consumers.get(consumer);
    if (!previous) return;
    consumers.delete(consumer);
    for (const key of previous) {
      const count = (uses.get(key) ?? 1) - 1;
      if (count > 0) uses.set(key, count);
      else uses.delete(key);
    }
  };

  return {
    use(consumer, references) {
      const keys = new Set<string>();
      let changed = false;
      let reopened = false;
      for (const reference of references) {
        const key = assetRefKey(reference);
        keys.add(key);
        if (!states.has(key) && !isValid(reference)) {
          states.set(key, { status: "invalid" });
          changed = true;
        }
      }
      release(consumer);
      consumers.set(consumer, keys);
      for (const key of keys) {
        const count = uses.get(key) ?? 0;
        uses.set(key, count + 1);
        // A retained answer used again: its retry or refresh deadline counts again.
        reopened ||= count === 0 && states.has(key);
        touch(key);
      }
      prune();
      const at = now();
      for (const key of keys) if (due(key, at)) queued.add(key);
      // Frames of one board ask in the same task: one request serves them all.
      if (queued.size > 0 && flushTimer === null && !stopped) flushTimer = setTimeout(flush, 0);
      if (reopened) scheduleWake();
      if (changed) notify();
    },
    release(consumer) {
      release(consumer);
      prune();
      scheduleWake();
    },
    settled(references) {
      return references.every((reference) => states.has(assetRefKey(reference)));
    },
    resolve(reference) {
      const state = states.get(assetRefKey(reference));
      return state?.status === "ready" && now() < state.expiresAt ? state.url : undefined;
    },
    keyOf(references) {
      return references
        .map((reference) => {
          const key = assetRefKey(reference);
          return `${key}=${resolutionOf(states.get(key))}`;
        })
        .join(" ");
    },
    invalidate(match = isAlias) {
      let changed = false;
      for (const key of new Set([...states.keys(), ...inflight.keys()])) {
        if (!match(referenceOf(key))) continue;
        changed ||= states.has(key);
        states.delete(key);
        inflight.delete(key);
        // Asked again for the frames using it, also when it still waited for its first answer.
        if (used(key)) queued.add(key);
      }
      if (queued.size > 0 && flushTimer === null && !stopped) flushTimer = setTimeout(flush, 0);
      scheduleWake();
      if (changed) notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      if (!stopped) return;
      stopped = false;
      const at = now();
      for (const key of states.keys()) if (due(key, at)) queued.add(key);
      flush();
      scheduleWake();
    },
    stop() {
      stopped = true;
      if (flushTimer !== null) clearTimeout(flushTimer);
      if (wakeTimer !== null) clearTimeout(wakeTimer);
      flushTimer = null;
      wakeTimer = null;
    },
  };
}

/** The asset URLs of the project the frames below belong to; null resolves nothing. */
export const AssetUrlStoreContext = createContext<AssetUrlStore | null>(null);

/**
 * A store for the signed-in user in `scope`: a new one whenever the user, workspace or project
 * changes, so no answer outlives its scope; null without a scope. Running while mounted.
 */
export function useProjectAssetUrls(
  api: ApiClient,
  scope: { userId: string; workspaceId: string; projectId: string } | null,
): AssetUrlStore | null {
  const userId = scope?.userId ?? null;
  const workspaceId = scope?.workspaceId ?? null;
  const projectId = scope?.projectId ?? null;
  const store = useMemo(
    () =>
      userId === null || workspaceId === null || projectId === null
        ? null
        : createAssetUrlStore({
            fetchUrls: (request) =>
              api.json("POST", `/projects/${projectId}/asset-urls`, AssetUrlsResponse, request),
          }),
    [api, userId, workspaceId, projectId],
  );
  useEffect(() => {
    if (!store) return;
    store.start();
    return () => {
      store.stop();
    };
  }, [store]);
  return store;
}

/** Matches the alias references with one of these names. */
export function namedAliases(aliases: readonly string[]): (reference: AssetReference) => boolean {
  const names = new Set(aliases);
  return (reference) => reference.kind === "alias" && names.has(reference.alias);
}

/**
 * Makes the open frames of the project ask again for their aliases: for the handler of alias
 * changes (a repoint, a new or deleted alias), from this user or another. Without names every
 * alias is asked again.
 */
export function useInvalidateAssetAliases(): (aliases?: readonly string[]) => void {
  const store = useContext(AssetUrlStoreContext);
  return useCallback(
    (aliases?: readonly string[]) => {
      if (aliases === undefined) {
        store?.invalidate();
        return;
      }
      store?.invalidate(namedAliases(aliases));
    },
    [store],
  );
}

/**
 * The resolver frames compose with: the project's store, and a version that changes whenever one
 * of its answers does, so frames ask again for theirs (and reload when theirs changed).
 */
export function useAssetResolver(): { store: AssetUrlStore | null; version: number } {
  const store = useContext(AssetUrlStoreContext);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    if (!store) return;
    return store.subscribe(() => {
      setVersion((value) => value + 1);
    });
  }, [store]);
  return { store, version };
}
