import { DEFAULT_REDIS_KEY_PREFIX } from "@virta/schema/doc-flush";
import {
  DEFAULT_SESSION_ABSOLUTE_TTL_SECONDS,
  DEFAULT_SESSION_TTL_SECONDS,
} from "@virta/schema/session";
import { z } from "zod";

const EnvFields = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  COLLAB_PORT: z.coerce.number().int().min(0).max(65535).default(3102),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  /**
   * Namespace of the live document flush channels and keys; must match the API. Deployments
   * sharing a Redis server use different values (pub/sub spans every logical database).
   */
  REDIS_KEY_PREFIX: z.string().min(1).default(DEFAULT_REDIS_KEY_PREFIX),
  /** Browser WebSocket upgrades are accepted only from this origin (cross-site hijacking defence). */
  WEB_URL: z.url({ protocol: /^https?$/ }),
  /** Must match the API: it selects the session cookie name. */
  SESSION_COOKIE_SECURE: z.stringbool().default(true),
  /** Must match the API: sliding session lifetime, extended on every connection. */
  SESSION_TTL_SECONDS: z.coerce.number().int().min(60).default(DEFAULT_SESSION_TTL_SECONDS),
  /** Must match the API: hard maximum session age. */
  SESSION_ABSOLUTE_TTL: z.coerce
    .number()
    .int()
    .min(60)
    .default(DEFAULT_SESSION_ABSOLUTE_TTL_SECONDS),
  COLLAB_FLUSH_TIMEOUT_MS: z.coerce.number().int().positive().default(3000),
  COLLAB_VERSION_INTERVAL_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(30 * 60_000),
  COLLAB_VERSION_IDLE_GAP_MS: z.coerce
    .number()
    .int()
    .positive()
    .default(5 * 60_000),
  /** Buffered document updates are written to Postgres this long after the first one (02 §3). */
  COLLAB_PERSIST_FLUSH_INTERVAL_MS: z.coerce.number().int().min(1).default(2000),
  /** Buffered updates are also written as soon as a document has this many pending. */
  COLLAB_PERSIST_FLUSH_MAX_UPDATES: z.coerce.number().int().min(1).default(100),
  /** A warning is logged when a document has more unpersisted updates than this. */
  COLLAB_PERSIST_BACKLOG_WARN_THRESHOLD: z.coerce.number().int().min(1).default(10_000),
  /**
   * Backpressure: a client update that would take a document past this many unpersisted updates,
   * or bytes, is refused, and so are later ones until its buffer has drained to half (database
   * outage); clients keep their edits meanwhile.
   */
  COLLAB_PERSIST_DOC_MAX_UPDATES: z.coerce.number().int().min(1).default(50_000),
  COLLAB_PERSIST_DOC_MAX_BYTES: z.coerce
    .number()
    .int()
    .min(1)
    .default(64 * 1024 * 1024),
  /** Likewise for every document, past this many unpersisted bytes of all documents together. */
  COLLAB_PERSIST_MAX_BYTES: z.coerce
    .number()
    .int()
    .min(1)
    .default(256 * 1024 * 1024),
  /** A checkpoint compaction is requested after this many persisted updates of a document (02 §3). */
  COLLAB_COMPACT_EVERY_UPDATES: z.coerce.number().int().min(1).default(500),
  /** ... or this long after the first persisted update not yet covered by a request. */
  COLLAB_COMPACT_ACTIVITY_MS: z.coerce.number().int().min(1).default(600_000),
  /** How often expired locks are swept (exactly-once `expired` events, shared with the API). */
  LOCK_SWEEP_INTERVAL_MS: z.coerce.number().int().min(50).default(1000),
  /**
   * Open connections re-check their session and role this often, so a missed access event never
   * keeps access for longer (access-revalidation.ts).
   */
  COLLAB_ACCESS_RECHECK_INTERVAL_MS: z.coerce.number().int().min(50).default(60_000),
  /**
   * A connection whose access has not been verified successfully for this long is closed (fail
   * closed), whatever the events or the check latency; must exceed the re-check interval.
   */
  COLLAB_ACCESS_DEADLINE_MS: z.coerce.number().int().min(100).default(120_000),
  /** Consecutive failed re-checks after which a connection is closed (fail closed). */
  COLLAB_ACCESS_RECHECK_MAX_FAILURES: z.coerce.number().int().min(1).default(3),
  /**
   * Largest WebSocket message accepted; bigger ones close the socket. Bounds the work done on
   * one message (decoding, schema version check, applying).
   */
  COLLAB_MAX_MESSAGE_BYTES: z.coerce
    .number()
    .int()
    .min(64 * 1024)
    .default(16 * 1024 * 1024),
  /** Graceful shutdown (closing connections, flushing updates) is abandoned after this long. */
  COLLAB_SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1).default(10_000),
  /**
   * Shared secret for internal services (worker, MCP server) connecting without a user session.
   * Sent as the provider token. Unset or empty disables service connections.
   */
  COLLAB_SERVICE_TOKEN: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().min(32, "must be at least 32 characters").optional(),
  ),
  /**
   * Credential of the MCP server, good only for agent sessions: sent with an agent session's id
   * and secret, it opens that session's project as the agent, and nothing else. Must differ
   * from COLLAB_SERVICE_TOKEN. Unset or empty disables agent sessions.
   */
  COLLAB_AGENT_TOKEN: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().min(32, "must be at least 32 characters").optional(),
  ),
});

const EnvSchema = EnvFields.refine(
  (env) => env.COLLAB_ACCESS_DEADLINE_MS > env.COLLAB_ACCESS_RECHECK_INTERVAL_MS,
  { message: "must exceed COLLAB_ACCESS_RECHECK_INTERVAL_MS", path: ["COLLAB_ACCESS_DEADLINE_MS"] },
).refine(
  (env) =>
    env.COLLAB_AGENT_TOKEN === undefined || env.COLLAB_AGENT_TOKEN !== env.COLLAB_SERVICE_TOKEN,
  { message: "must differ from COLLAB_SERVICE_TOKEN", path: ["COLLAB_AGENT_TOKEN"] },
);

export type Config = z.infer<typeof EnvSchema>;

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const result = EnvSchema.safeParse(env);
  if (result.success) return result.data;
  const lines = result.error.issues.map((issue) => {
    const name = issue.path.join(".");
    const missing = env[name] === undefined || env[name] === "";
    return `  ${name}: ${missing ? "is required but not set" : issue.message}`;
  });
  throw new ConfigError(`Invalid environment configuration:\n${lines.join("\n")}`);
}
