import { MCP_CREDENTIAL_LIMITS, requiresOptIn, type McpScope } from "@virta/schema";
import { RateLimitedError } from "@virta/schema/errors";
import type { Redis } from "ioredis";

// Fixed window counter: the first hit in a window sets its expiry atomically with the increment.
const HIT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return { count, redis.call('PTTL', KEYS[1]) }
`;

/** Sensitive operations use a tighter budget, including read-only admin calls. */
export type CallKind = "read" | "write" | "sensitive";

export type CallLimits = Record<"read" | "write", { limit: number; windowSeconds: number }> & {
  sensitive?: { limit: number; windowSeconds: number };
};

export type RateLimits = {
  /** Every call made with one API token or OAuth grant, in any project. */
  credential: CallLimits;
  /** Calls of one agent session, so a single project's session cannot use up the whole budget. */
  session: CallLimits;
};

/** Calls per minute, shared across instances. */
export const DEFAULT_RATE_LIMITS: RateLimits = {
  credential: MCP_CREDENTIAL_LIMITS,
  session: {
    read: { limit: 300, windowSeconds: 60 },
    sensitive: { limit: 8, windowSeconds: 60 },
    write: { limit: 30, windowSeconds: 60 },
  },
};

/**
 * Admin scopes get the tight budget. Destructive edits inside a project (deleting a node, a
 * flow, a page) stay on the write budget so agents can work at a normal pace; they are already
 * bounded by the write limit and recoverable from version history.
 */
export function callKindOf(scopes: readonly McpScope[]): CallKind {
  if (scopes.some(requiresOptIn)) return "sensitive";
  return scopes.every((scope) => scope === "read") ? "read" : "write";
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
    const { limit, windowSeconds } = this.limits[scope][kind] ?? this.limits[scope].write;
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
