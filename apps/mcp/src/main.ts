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
import { registerResources } from "./resources";
import { createServer } from "./server";
import { AgentSessions } from "./session/agent-session";
import { CallRateLimiter } from "./session/rate-limit";
import { registerReadTools } from "./tools/read";
import { configureCursorKey } from "./tools/read/common";
import { ToolRegistry } from "./tools/registry";
import { registerAssetTools } from "./tools/write/asset";
import { registerBoardWrites } from "./tools/write/board";
import { registerCommentWrites } from "./tools/write/comment";
import { registerComponentWrites } from "./tools/write/component";
import { registerExport } from "./tools/write/export";
import { registerFlowWrites } from "./tools/write/flow";
import { registerFrameWrites } from "./tools/write/frame";
import { registerGit } from "./tools/write/git";
import { registerLibraryWrites } from "./tools/write/library";
import { registerNodeWrites } from "./tools/write/node";
import { registerPageTools } from "./tools/write/page";
import { registerPageStructure } from "./tools/write/page-structure";
import { registerProjectWrites } from "./tools/write/project";
import { registerSnapshotWrites } from "./tools/write/snapshot";
import { registerTokenWrites } from "./tools/write/tokens";
import { registerVersionWrites } from "./tools/write/version";
import { registerWireframeWrites } from "./tools/write/wireframe";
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
  registerReadTools(registry, api);
  registerBoardWrites(registry, { db });
  registerSnapshotWrites(registry, api);
  registerProjectWrites(registry, { db });
  registerNodeWrites(registry, { db });
  registerFrameWrites(registry, { db });
  registerFlowWrites(registry, { db });
  registerComponentWrites(registry, { db });
  registerTokenWrites(registry, { db });
  registerAssetTools(registry, api);
  registerLibraryWrites(registry, api);
  registerExport(registry, api);
  registerGit(registry, api);
  registerVersionWrites(registry, api);
  registerWireframeWrites(registry, { db });
  registerCommentWrites(registry, api);
  registerPageStructure(registry, db);
  registerPageTools(registry, { db });
  registerResources(registry, { db });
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
