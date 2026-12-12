import { randomUUID } from "node:crypto";
import { NotFoundError } from "@virta/schema/errors";
import type { ConnectionContext } from "../auth";
import type { Extension } from "@hocuspocus/server";
import type { Redis } from "ioredis";

const leaseMs = 30_000;
const memberKey = Symbol("version-session");
type SessionContext = ConnectionContext & { [memberKey]?: string };

// Redis time gives every collab instance the same clock. A dirty project stays scheduled
// until capture succeeds, even if its final connection disappears with a crashed process.
const record = `
local sessions, activity, schedule = KEYS[1], KEYS[2], KEYS[3]
local project, event, member = ARGV[1], ARGV[2], ARGV[3]
local time = redis.call('TIME')
local now = time[1] * 1000 + math.floor(time[2] / 1000)
local lease = tonumber(ARGV[4])
redis.call('ZREMRANGEBYSCORE', sessions, '-inf', now)
if event == 'open' then
  redis.call('ZADD', sessions, now + lease, member)
  redis.call('PEXPIRE', sessions, lease * 2)
elseif event == 'close' then
  redis.call('ZREM', sessions, member)
elseif event == 'edit' then
  local last = tonumber(redis.call('HGET', activity, 'last'))
  if not last or now - last > tonumber(ARGV[5]) then
    redis.call('HSET', activity, 'first', now)
  end
  redis.call('HSET', activity, 'last', now)
end
local first = tonumber(redis.call('HGET', activity, 'first'))
local last = tonumber(redis.call('HGET', activity, 'last'))
local deadline = first and first + tonumber(ARGV[6])
local continuous = deadline and now >= deadline and last > first and now - last <= tonumber(ARGV[5])
if last and (continuous or redis.call('ZCARD', sessions) == 0) then
  redis.call('HSET', activity, 'pending', ARGV[7])
  redis.call('HDEL', activity, 'first', 'last')
end
local pending = redis.call('HGET', activity, 'pending')
if pending then
  redis.call('ZADD', schedule, 'NX', now, project)
  if event == 'poll' then
    if not redis.call('SET', KEYS[4], ARGV[7], 'NX', 'PX', lease) then return false end
    redis.call('ZADD', schedule, now + lease, project)
    return pending
  end
  if event ~= 'open' then redis.call('ZADD', schedule, 'LT', now, project) end
elseif redis.call('HEXISTS', activity, 'last') == 1 then
  local check = now + lease
  if deadline and deadline > now then check = math.min(check, deadline) end
  redis.call('ZADD', schedule, check, project)
else
  redis.call('ZREM', schedule, project)
end
return false`;

const acknowledge = `
if redis.call('GET', KEYS[3]) ~= ARGV[3] then return end
redis.call('DEL', KEYS[3])
if redis.call('HGET', KEYS[1], 'pending') == ARGV[2] then
  redis.call('HDEL', KEYS[1], 'pending')
  if redis.call('EXISTS', KEYS[1]) == 0 then redis.call('ZREM', KEYS[2], ARGV[1]) end
end`;

type Options = {
  redis: Redis;
  prefix: string;
  intervalMs: number;
  idleGapMs: number;
  capture: (projectId: string) => Promise<unknown>;
  onError: (error: unknown) => void;
};

export class AutomaticVersions {
  readonly extension: Extension<ConnectionContext>;
  private readonly connections = new Map<string, string>();
  private readonly missedEdits = new Set<string>();
  private readonly schedule: string;
  private running: Promise<void> | undefined;
  private readonly timer: NodeJS.Timeout;
  private readonly heartbeat: NodeJS.Timeout;

  constructor(private readonly options: Options) {
    this.schedule = options.prefix + "versions:due";
    this.extension = {
      connected: async ({ context }) => {
        if (context.owner.kind !== "project") return;
        const member = randomUUID();
        (context as SessionContext)[memberKey] = member;
        this.connections.set(member, context.owner.projectId);
        await this.event(context.owner.projectId, "open", member);
      },
      onChange: async ({ context }) => {
        if (context.owner?.kind === "project") await this.edit(context.owner.projectId);
      },
      onDisconnect: async ({ context }) => {
        const member = (context as SessionContext)[memberKey];
        if (!member || context.owner.kind !== "project") return;
        this.connections.delete(member);
        await this.event(context.owner.projectId, "close", member).catch(options.onError);
      },
    };
    this.timer = setInterval(() => void this.poll(), Math.min(1000, options.intervalMs));
    this.heartbeat = setInterval(() => {
      for (const [member, project] of this.connections)
        void this.event(project, "open", member).catch(options.onError);
    }, leaseMs / 3);
  }

  // Preserve the dirty signal across a transient Redis outage. If the socket closed in
  // the meantime, recording the edit on recovery will also schedule the final capture.
  private async edit(project: string) {
    try {
      await this.event(project, "edit");
    } catch (error) {
      this.missedEdits.add(project);
      this.options.onError(error);
    }
  }

  private activity(project: string) {
    return this.options.prefix + "versions:activity:" + project;
  }

  private event(project: string, event: string, member = "", token: string = randomUUID()) {
    return this.options.redis.eval(
      record,
      4,
      this.options.prefix + "versions:sessions:" + project,
      this.activity(project),
      this.schedule,
      this.activity(project) + ":lock",
      project,
      event,
      member,
      leaseMs,
      this.options.idleGapMs,
      this.options.intervalMs,
      token,
    );
  }

  private poll() {
    this.running ??= this.process()
      .catch(this.options.onError)
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  private async process() {
    const { redis, capture, onError } = this.options;
    for (const project of [...this.missedEdits]) {
      this.missedEdits.delete(project);
      await this.edit(project);
    }
    const [seconds, micros] = await redis.time();
    const due = await redis.zrangebyscore(
      this.schedule,
      "-inf",
      Number(seconds) * 1000 + Number(micros) / 1000,
      "LIMIT",
      0,
      64,
    );
    for (const project of due) {
      const claim = randomUUID();
      const token = await this.event(project, "poll", "", claim);
      if (typeof token !== "string") continue;
      try {
        await capture(project);
      } catch (error) {
        if (!(error instanceof NotFoundError)) {
          onError(error);
          continue;
        }
      }
      await redis.eval(
        acknowledge,
        3,
        this.activity(project),
        this.schedule,
        this.activity(project) + ":lock",
        project,
        token,
        claim,
      );
    }
  }

  async stop() {
    clearInterval(this.timer);
    clearInterval(this.heartbeat);
    await this.running;
  }
}
