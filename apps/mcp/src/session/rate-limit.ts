import { RateLimitedError } from "@virta/schema/errors";
import type { McpScope } from "@virta/schema";
import type { Redis } from "ioredis";

// Fixed window counter: the first hit in a window sets its expiry atomically with the increment.
const HIT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return { count, redis.call('PTTL', KEYS[1]) }
`;

/** Read calls only look; every other scope changes something and has the tighter budget. */
export type CallKind = "read" | "write";

export type CallLimits = Record<CallKind, { limit: number; windowSeconds: number }>;

export type RateLimits = {
  /** Every call made with one API token or OAuth grant, in any project. */
  credential: CallLimits;
  /** Calls of one agent session, so a single project's session cannot use up the whole budget. */
  session: CallLimits;
};

/** Calls per minute; the credential budget is the one the MCP access tab lists. */
export const DEFAULT_RATE_LIMITS: RateLimits = {
  credential: {
    read: { limit: 600, windowSeconds: 60 },
    write: { limit: 60, windowSeconds: 60 },
  },
  session: {
    read: { limit: 300, windowSeconds: 60 },
    write: { limit: 30, windowSeconds: 60 },
  },
};

export function callKindOf(permission: McpScope): CallKind {
  return permission === "read" ? "read" : "write";
}

export type RateLimitLog = (entry: {
  level: "warn";
  message: string;
  scope: "credential" | "session";
  kind: CallKind;
  credentialId: string;
  agentSessionId: string | null;
}) => void;

/**
 * Redis rate limits of tool calls (14 · Architecture: per API token and MCP session). Every call
 * counts against its credential; calls working in a project also count against the agent session.
 * Counters are shared by every MCP instance. A call over a limit fails with `rate_limited` and is
 * logged.
 */
export class CallRateLimiter {
  constructor(
    private readonly redis: Pick<Redis, "eval">,
    private readonly log: RateLimitLog,
    private readonly limits: RateLimits = DEFAULT_RATE_LIMITS,
  ) {}

  credential(credentialId: string, kind: CallKind): Promise<void> {
    return this.count("credential", credentialId, kind, { credentialId, agentSessionId: null });
  }

  session(agentSessionId: string, credentialId: string, kind: CallKind): Promise<void> {
    return this.count("session", agentSessionId, kind, { credentialId, agentSessionId });
  }

  private async count(
    scope: "credential" | "session",
    id: string,
    kind: CallKind,
    subject: { credentialId: string; agentSessionId: string | null },
  ): Promise<void> {
    const { limit, windowSeconds } = this.limits[scope][kind];
    const [count, ttlMs] = (await this.redis.eval(
      HIT_SCRIPT,
      1,
      `ratelimit:mcp:${scope}:${kind}:${id}`,
      windowSeconds * 1000,
    )) as [number, number];
    if (count <= limit) return;
    this.log({ level: "warn", message: "MCP rate limit exceeded", scope, kind, ...subject });
    throw new RateLimitedError(Math.max(1, Math.ceil(Math.max(ttlMs, 0) / 1000)));
  }
}
