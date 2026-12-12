import { randomBytes } from "node:crypto";
import { z } from "zod";
import { ConflictError, LockedError, ValidationError } from "../errors";
import {
  DEFAULT_LOCK_TTL_SECONDS,
  LOCK_EVENTS_CHANNEL,
  LockEvent,
  LockHolder,
  LockObjectId,
  LockProjectId,
  lockKey,
  lockProjectIndexKey,
  type LockActorKind,
  type LockGrant,
} from "../locks";

/**
 * Authoritative lock registry on Redis, shared by api, collab and mcp. Every operation is one Lua
 * script, so check, write and event publication are atomic. Server-only: no browser entry point
 * imports this module.
 *
 * Expiry: Redis TTLs delete keys silently (keyspace notifications are off by default and would
 * need server configuration on every self-hosted Redis). Instead each lock is also listed in a
 * sorted set scored by its expiry time, and `sweepExpiredLocks` atomically removes due entries
 * and publishes `expired` events. Any number of processes may run the sweeper; an entry is
 * emitted exactly once.
 */

/** Sorted set of `<projectId>:<objectId>` scored by expiry (ms). */
export const LOCK_EXPIRY_INDEX = "locks:expiry";

/** The subset of a Redis client the registry needs (satisfied by ioredis). */
export interface LockRedis {
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

/** The subset of a Redis subscriber connection needed to receive events (satisfied by ioredis). */
export interface LockSubscriber {
  subscribe(channel: string): Promise<unknown>;
  unsubscribe(channel: string): Promise<unknown>;
  on(event: "message", listener: (channel: string, message: string) => void): unknown;
  off(event: "message", listener: (channel: string, message: string) => void): unknown;
}

export type LockActor = {
  actorId: string;
  actorKind: LockActorKind;
  actorName: string;
};

const PRELUDE = `
local function now_ms()
  local t = redis.call('TIME')
  return tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
end
local function public_holder(v)
  return { actorId = v.actorId, actorKind = v.actorKind, actorName = v.actorName, since = v.since }
end
local function emit(channel, type_, project, object, holder, by, at)
  redis.call('PUBLISH', channel, cjson.encode({
    type = type_, projectId = project, objectId = object,
    holder = holder == nil and cjson.null or holder,
    by = by == nil and cjson.null or by, at = at }))
end
`;

// KEYS: lock key, expiry index, project index. ARGV: ttlMs, member, channel, project, object, value json.
const ACQUIRE = `${PRELUDE}
local cur = redis.call('GET', KEYS[1])
local ttl = tonumber(ARGV[1])
local at = now_ms()
if cur then
  local v = cjson.decode(cur)
  local mine = cjson.decode(ARGV[6])
  if v.actorId == mine.actorId then
    redis.call('PEXPIRE', KEYS[1], ttl)
    redis.call('ZADD', KEYS[2], at + ttl, ARGV[2])
    redis.call('SADD', KEYS[3], ARGV[5])
    return { 'renewed', cur }
  end
  return { 'locked', cur }
end
redis.call('SET', KEYS[1], ARGV[6], 'PX', ttl)
redis.call('ZADD', KEYS[2], at + ttl, ARGV[2])
redis.call('SADD', KEYS[3], ARGV[5])
emit(ARGV[3], 'acquired', ARGV[4], ARGV[5], public_holder(cjson.decode(ARGV[6])), nil, at)
return { 'acquired', ARGV[6] }
`;

// KEYS: lock key, expiry index. ARGV: actorId, token, ttlMs, member.
const HEARTBEAT = `${PRELUDE}
local cur = redis.call('GET', KEYS[1])
if not cur then return { 'gone' } end
local v = cjson.decode(cur)
if v.actorId ~= ARGV[1] then return { 'not_holder', cur } end
if v.token ~= ARGV[2] then return { 'stale', cur } end
local ttl = tonumber(ARGV[3])
redis.call('PEXPIRE', KEYS[1], ttl)
redis.call('ZADD', KEYS[2], now_ms() + ttl, ARGV[4])
return { 'ok', cur }
`;

// KEYS: lock key, expiry index, project index. ARGV: actorId, token, member, channel, project, object.
const RELEASE = `${PRELUDE}
local cur = redis.call('GET', KEYS[1])
if not cur then return { 'none' } end
local v = cjson.decode(cur)
if v.actorId ~= ARGV[1] then return { 'not_holder', cur } end
if v.token ~= ARGV[2] then return { 'stale', cur } end
redis.call('DEL', KEYS[1])
redis.call('ZREM', KEYS[2], ARGV[3])
redis.call('SREM', KEYS[3], ARGV[6])
emit(ARGV[4], 'released', ARGV[5], ARGV[6], public_holder(v), nil, now_ms())
return { 'released', cur }
`;

// KEYS: lock key, expiry index, project index. ARGV: byActorId, member, channel, project, object.
const FORCE_RELEASE = `${PRELUDE}
local cur = redis.call('GET', KEYS[1])
if not cur then return { 'none' } end
local v = cjson.decode(cur)
redis.call('DEL', KEYS[1])
redis.call('ZREM', KEYS[2], ARGV[2])
redis.call('SREM', KEYS[3], ARGV[5])
emit(ARGV[3], 'force_released', ARGV[4], ARGV[5], public_holder(v), ARGV[1], now_ms())
return { 'released', cur }
`;

// KEYS: lock key, expiry index, project index. ARGV: fromActorId, ttlMs, member, channel, project,
// object, new value json.
const TRANSFER = `${PRELUDE}
local cur = redis.call('GET', KEYS[1])
if not cur then return { 'none' } end
local v = cjson.decode(cur)
if v.actorId ~= ARGV[1] then return { 'not_holder', cur } end
local ttl = tonumber(ARGV[2])
local at = now_ms()
redis.call('SET', KEYS[1], ARGV[7], 'PX', ttl)
redis.call('ZADD', KEYS[2], at + ttl, ARGV[3])
redis.call('SADD', KEYS[3], ARGV[6])
emit(ARGV[4], 'released', ARGV[5], ARGV[6], public_holder(v), nil, at)
emit(ARGV[4], 'acquired', ARGV[5], ARGV[6], public_holder(cjson.decode(ARGV[7])), nil, at)
return { 'transferred', ARGV[7] }
`;

// KEYS: expiry index. ARGV: channel, batch size.
const SWEEP = `${PRELUDE}
local at = now_ms()
local due = redis.call('ZRANGEBYSCORE', KEYS[1], '-inf', at, 'LIMIT', 0, tonumber(ARGV[2]))
local expired = 0
for _, member in ipairs(due) do
  local pttl = redis.call('PTTL', 'lock:' .. member)
  if pttl > 0 then
    redis.call('ZADD', KEYS[1], at + pttl, member)
  else
    redis.call('ZREM', KEYS[1], member)
    local sep = string.find(member, ':', 1, true)
    local project = string.sub(member, 1, sep - 1)
    local object = string.sub(member, sep + 1)
    redis.call('SREM', 'locks:project:' .. project, object)
    emit(ARGV[1], 'expired', project, object, nil, nil, at)
    expired = expired + 1
  end
end
return expired
`;

// KEYS: project index. ARGV: lock key prefix. Returns { objectId, lock json } pairs of live locks.
const LIST_BY_PROJECT = `
local out = {}
for _, object in ipairs(redis.call('SMEMBERS', KEYS[1])) do
  local v = redis.call('GET', ARGV[1] .. object)
  if v then out[#out + 1] = { object, v } end
end
return out
`;

// KEYS: project index, expiry index. ARGV: project, channel.
const RELEASE_AGENTS = `${PRELUDE}
local ended = {}
for i = 3, #ARGV do ended[ARGV[i]] = true end
local at = now_ms()
for _, object in ipairs(redis.call('SMEMBERS', KEYS[1])) do
  local member = ARGV[1] .. ':' .. object
  local key = 'lock:' .. member
  local raw = redis.call('GET', key)
  if raw then
    local holder = cjson.decode(raw)
    if holder.actorKind == 'agent' and ended[holder.actorId] then
      redis.call('DEL', key)
      redis.call('ZREM', KEYS[2], member)
      redis.call('SREM', KEYS[1], object)
      emit(ARGV[2], 'released', ARGV[1], object, public_holder(holder), nil, at)
    end
  end
end
return 1
`;

// KEYS: lock key. Returns {} when free, else { lock json, remaining ms }.
const LEASE = `
local v = redis.call('GET', KEYS[1])
if not v then return {} end
return { v, redis.call('PTTL', KEYS[1]) }
`;

/** A held lock and how long it lives without a renewal, measured by Redis. */
export type LockLease = { holder: LockHolder; ttlMs: number };

const StoredLock = LockHolder.extend({ token: z.string().min(1) });
const ScriptReply = z.tuple([z.string()]).rest(z.string());

function parseReply(raw: unknown): { status: string; stored: z.infer<typeof StoredLock> | null } {
  const reply = ScriptReply.parse(raw);
  const [status, json] = reply;
  return { status, stored: json === undefined ? null : StoredLock.parse(JSON.parse(json)) };
}

function toHolder(stored: z.infer<typeof StoredLock>): LockHolder {
  return {
    actorId: stored.actorId,
    actorKind: stored.actorKind,
    actorName: stored.actorName,
    since: stored.since,
  };
}

function toLocked(stored: z.infer<typeof StoredLock>): LockedError {
  return new LockedError(stored.actorName, stored.since);
}

function assertIds(projectId: string, objectId: string): void {
  const issues: { path: string[]; code: string; message: string }[] = [];
  for (const [name, schema, value] of [
    ["projectId", LockProjectId, projectId],
    ["objectId", LockObjectId, objectId],
  ] as const) {
    for (const issue of schema.safeParse(value).error?.issues ?? []) {
      issues.push({ path: [name], code: issue.code, message: issue.message });
    }
  }
  if (issues.length > 0) throw new ValidationError(issues);
}

export type LockRegistryOptions = {
  /** Lock lifetime without a heartbeat. */
  ttlSeconds?: number;
  /** Channel for change events; override only in tests. */
  channel?: string;
};

export class LockRegistry {
  private readonly ttlMs: number;
  private readonly channel: string;

  constructor(
    private readonly redis: LockRedis,
    options: LockRegistryOptions = {},
  ) {
    this.ttlMs = Math.round((options.ttlSeconds ?? DEFAULT_LOCK_TTL_SECONDS) * 1000);
    this.channel = options.channel ?? LOCK_EVENTS_CHANNEL;
  }

  /**
   * Takes the lock atomically. The same actor re-acquiring renews it and gets the same grant
   * (idempotent, no event). Another holder yields `LockedError` with its name and `since`.
   */
  async acquire(projectId: string, objectId: string, actor: LockActor): Promise<LockGrant> {
    return (await this.acquireWithStatus(projectId, objectId, actor)).grant;
  }

  async acquireWithStatus(
    projectId: string,
    objectId: string,
    actor: LockActor,
  ): Promise<{ grant: LockGrant; acquired: boolean }> {
    assertIds(projectId, objectId);
    const value: LockGrant = {
      actorId: actor.actorId,
      actorKind: actor.actorKind,
      actorName: actor.actorName,
      since: new Date().toISOString(),
      token: randomBytes(24).toString("base64url"),
    };
    const { status, stored } = parseReply(
      await this.redis.eval(
        ACQUIRE,
        3,
        lockKey(projectId, objectId),
        LOCK_EXPIRY_INDEX,
        lockProjectIndexKey(projectId),
        this.ttlMs,
        `${projectId}:${objectId}`,
        this.channel,
        projectId,
        objectId,
        JSON.stringify(value),
      ),
    );
    if (stored === null) throw new Error("Lock acquire returned no value");
    if (status === "locked") throw toLocked(stored);
    return { grant: stored, acquired: status === "acquired" };
  }

  /** Extends the lock. Only the holder with the grant's token may; an expired lock is `conflict`. */
  async heartbeat(
    projectId: string,
    objectId: string,
    actorId: string,
    token: string,
  ): Promise<LockHolder> {
    assertIds(projectId, objectId);
    const { status, stored } = parseReply(
      await this.redis.eval(
        HEARTBEAT,
        2,
        lockKey(projectId, objectId),
        LOCK_EXPIRY_INDEX,
        actorId,
        token,
        this.ttlMs,
        `${projectId}:${objectId}`,
      ),
    );
    if (status === "gone") throw new ConflictError("Lock expired or released");
    if (stored === null) throw new Error("Lock heartbeat returned no value");
    if (status === "not_holder") throw toLocked(stored);
    if (status === "stale") throw new ConflictError("Stale lock token");
    return toHolder(stored);
  }

  /**
   * Releases the lock. Idempotent: returns false when nothing was held. A stale token or a
   * different actor cannot release a lock now held by someone else (`LockedError`).
   */
  async release(
    projectId: string,
    objectId: string,
    actorId: string,
    token: string,
  ): Promise<boolean> {
    assertIds(projectId, objectId);
    const { status, stored } = parseReply(
      await this.redis.eval(
        RELEASE,
        3,
        lockKey(projectId, objectId),
        LOCK_EXPIRY_INDEX,
        lockProjectIndexKey(projectId),
        actorId,
        token,
        `${projectId}:${objectId}`,
        this.channel,
        projectId,
        objectId,
      ),
    );
    if (status === "none") return false;
    if (status === "not_holder" && stored !== null) throw toLocked(stored);
    if (status === "stale") throw new ConflictError("Stale lock token");
    return true;
  }

  /** Release only grants still owned by sessions invalidated by the committed restore. */
  async releaseProjectAgents(projectId: string, sessionIds: string[]): Promise<void> {
    LockProjectId.parse(projectId);
    await this.redis.eval(
      RELEASE_AGENTS,
      2,
      lockProjectIndexKey(projectId),
      LOCK_EXPIRY_INDEX,
      projectId,
      this.channel,
      ...sessionIds,
    );
  }

  /**
   * Removes the lock whoever holds it and returns the previous holder (null when free).
   * Authorization (admins only) is the caller's job.
   */
  async forceRelease(
    projectId: string,
    objectId: string,
    byActorId: string,
  ): Promise<LockHolder | null> {
    assertIds(projectId, objectId);
    const { status, stored } = parseReply(
      await this.redis.eval(
        FORCE_RELEASE,
        3,
        lockKey(projectId, objectId),
        LOCK_EXPIRY_INDEX,
        lockProjectIndexKey(projectId),
        byActorId,
        `${projectId}:${objectId}`,
        this.channel,
        projectId,
        objectId,
      ),
    );
    return status === "none" || stored === null ? null : toHolder(stored);
  }

  /**
   * Hands a lock held by `fromActorId` straight to `to` (an accepted control request), with a
   * fresh token and TTL, in one step so nobody else can take it in between. Publishes `released`
   * for the previous holder and `acquired` for the new one, like a release followed by an
   * acquire. `to` gets its token by acquiring again (same actor: the same grant). Fails with
   * `conflict` when the lock is free and `LockedError` when someone else holds it.
   * Authorization is the caller's job.
   */
  async transfer(
    projectId: string,
    objectId: string,
    fromActorId: string,
    to: LockActor,
  ): Promise<LockHolder> {
    assertIds(projectId, objectId);
    const value: LockGrant = {
      actorId: to.actorId,
      actorKind: to.actorKind,
      actorName: to.actorName,
      since: new Date().toISOString(),
      token: randomBytes(24).toString("base64url"),
    };
    const { status, stored } = parseReply(
      await this.redis.eval(
        TRANSFER,
        3,
        lockKey(projectId, objectId),
        LOCK_EXPIRY_INDEX,
        lockProjectIndexKey(projectId),
        fromActorId,
        this.ttlMs,
        `${projectId}:${objectId}`,
        this.channel,
        projectId,
        objectId,
        JSON.stringify(value),
      ),
    );
    if (status === "none") throw new ConflictError("Lock expired or released");
    if (stored === null) throw new Error("Lock transfer returned no value");
    if (status === "not_holder") throw toLocked(stored);
    return toHolder(stored);
  }

  /** Current holder without the token, or null when free. */
  async get(projectId: string, objectId: string): Promise<LockHolder | null> {
    assertIds(projectId, objectId);
    const raw = await this.redis.eval(
      "local v = redis.call('GET', KEYS[1]); if v then return { v } else return {} end",
      1,
      lockKey(projectId, objectId),
    );
    const [json] = z.array(z.string()).parse(raw);
    return json === undefined ? null : toHolder(StoredLock.parse(JSON.parse(json)));
  }

  /**
   * Current holder without the token and the lock's remaining lifetime, both read atomically;
   * null when free. `ttlMs` is relative (Redis PTTL), so a caller can turn it into a deadline on
   * its own monotonic clock without comparing clocks of different machines.
   */
  async lease(projectId: string, objectId: string): Promise<LockLease | null> {
    assertIds(projectId, objectId);
    const raw = await this.redis.eval(LEASE, 1, lockKey(projectId, objectId));
    const reply = z.union([z.tuple([]), z.tuple([z.string(), z.number().int()])]).parse(raw);
    if (reply.length === 0) return null;
    const [json, ttlMs] = reply;
    // A lock always has a TTL; one without (or already gone) grants nothing.
    if (ttlMs <= 0) return null;
    return { holder: toHolder(StoredLock.parse(JSON.parse(json))), ttlMs };
  }

  /**
   * Holders of every live lock of a project, without tokens. Reads the per-project index (kept
   * atomically by the scripts and the sweeper), so the cost follows the number of locks, not the
   * size of the keyspace. A lock whose TTL ran out is skipped even before the sweeper removes it.
   */
  async listByProject(projectId: string): Promise<{ objectId: string; holder: LockHolder }[]> {
    for (const issue of LockProjectId.safeParse(projectId).error?.issues ?? []) {
      throw new ValidationError([
        { path: ["projectId"], code: issue.code, message: issue.message },
      ]);
    }
    const raw = await this.redis.eval(
      LIST_BY_PROJECT,
      1,
      lockProjectIndexKey(projectId),
      `lock:${projectId}:`,
    );
    const rows = z.array(z.tuple([z.string(), z.string()])).parse(raw);
    return rows.map(([objectId, json]) => ({
      objectId,
      holder: toHolder(StoredLock.parse(JSON.parse(json))),
    }));
  }

  /**
   * Emits `expired` events for locks whose TTL has run out. Returns how many were emitted.
   * Safe to call from several processes concurrently.
   */
  async sweepExpired(batchSize = 100): Promise<number> {
    const emitted = await this.redis.eval(SWEEP, 1, LOCK_EXPIRY_INDEX, this.channel, batchSize);
    return z.number().parse(emitted);
  }
}

/** Runs `registry.sweepExpired` every `intervalMs`; returns a stop function. */
export function startLockSweeper(
  registry: Pick<LockRegistry, "sweepExpired">,
  intervalMs: number,
  onError: (error: unknown) => void = () => undefined,
): () => void {
  let running = false;
  const timer = setInterval(() => {
    if (running) return;
    running = true;
    registry
      .sweepExpired()
      .catch(onError)
      .finally(() => {
        running = false;
      });
  }, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}

/**
 * Subscribes `subscriber` (a dedicated connection) to lock events and calls `onEvent` with each
 * valid one. Returns an unsubscribe function.
 */
export async function subscribeLockEvents(
  subscriber: LockSubscriber,
  onEvent: (event: LockEvent) => void,
  channel: string = LOCK_EVENTS_CHANNEL,
): Promise<() => Promise<void>> {
  const listener = (received: string, message: string) => {
    if (received !== channel) return;
    let json: unknown;
    try {
      json = JSON.parse(message);
    } catch {
      return;
    }
    const parsed = LockEvent.safeParse(json);
    if (parsed.success) onEvent(parsed.data);
  };
  subscriber.on("message", listener);
  await subscriber.subscribe(channel);
  return async () => {
    subscriber.off("message", listener);
    await subscriber.unsubscribe(channel);
  };
}
