import { createCredentialVerifier } from "@virta/schema/api-tokens";
import { createDb } from "@virta/schema/db";
import { LockRegistry } from "@virta/schema/lock-registry";
import { findMcpCredential, mcpResourceUrl } from "@virta/schema/oauth";
import { Redis } from "ioredis";
import { createBearerAuthenticate, protectedResourceMetadata } from "./auth";
import { clientAddress } from "./client-address";
import { ConfigError, loadConfig } from "./config";
import { AGENT_SESSIONS_DISABLED } from "./errors";
import { writeLog } from "./log";
import { createServer } from "./server";
import { AgentSessions } from "./session/agent-session";
import { CallRateLimiter } from "./session/rate-limit";
import { configureCursorKey } from "./tools/read/common";
import { registerAll } from "./tools/register-all";
import { ToolRegistry } from "./tools/registry";
import type { IncomingMessage } from "node:http";

function fail(error: unknown): never {
  const message =
    error instanceof ConfigError
      ? error.message
      : error instanceof Error
        ? (error.stack ?? error.message)
        : String(error);
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function bootstrap() {
  const config = loadConfig();
  if (!config.COLLAB_AGENT_TOKEN) writeLog({ level: "warn", message: AGENT_SESSIONS_DISABLED });
  const db = createDb(config.DATABASE_URL);
  const redis = new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1 });
  redis.on("error", (error: Error) => {
    process.stderr.write(
      `${JSON.stringify({ level: "warn", time: new Date().toISOString(), message: "Redis error", error: error.message })}\n`,
    );
  });
  const resource = mcpResourceUrl(config.MCP_URL);
  const clientKey = (req: IncomingMessage) => clientAddress(req, config.MCP_TRUSTED_PROXIES);
  const verifier = createCredentialVerifier({
    db,
    redis,
    lookup: (database, secret, now) => findMcpCredential(database, secret, resource, now),
  });
  const sessions = config.COLLAB_AGENT_TOKEN
    ? new AgentSessions({
        db,
        locks: new LockRegistry(redis),
        redis,
        redisPrefix: config.REDIS_KEY_PREFIX,
        collab: { url: config.MCP_COLLAB_URL, agentToken: config.COLLAB_AGENT_TOKEN },
        idleMs: config.MCP_SESSION_IDLE_MS,
        log: writeLog,
      })
    : undefined;
  const registry = new ToolRegistry({
    ...(sessions ? { sessions } : {}),
    limiter: new CallRateLimiter(redis, writeLog),
  });
  // Every instance shares this secret, so a cursor issued by one is accepted by the others.
  if (config.COLLAB_AGENT_TOKEN) configureCursorKey(config.COLLAB_AGENT_TOKEN);
  const api = { db, apiUrl: config.MCP_INTERNAL_API_URL ?? config.API_URL };
  registerAll(registry, api);
  const server = createServer({
    registry,
    allowedHosts: config.MCP_ALLOWED_HOSTS,
    authenticate: createBearerAuthenticate({ resource, verifier, clientKey }),
    clientSessionIdleMs: config.MCP_SESSION_IDLE_MS,
    onClientSessionClosed: (mcpSessionId) => {
      void sessions?.endClientSession(mcpSessionId);
    },
    resourceMetadata: protectedResourceMetadata({
      resource,
      authorizationServer: config.API_URL.replace(/\/+$/, ""),
    }),
  }).listen(config.MCP_PORT, "0.0.0.0");
  process.once("SIGTERM", () => {
    server.close();
    // Ending the sessions releases their locks and records the end.
    void (sessions?.closeAll() ?? Promise.resolve()).finally(() => {
      redis.disconnect();
      process.exit(0);
    });
  });
}

try {
  bootstrap();
} catch (error) {
  fail(error);
}
