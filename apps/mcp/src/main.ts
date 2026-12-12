import { createCredentialVerifier } from "@virta/schema/api-tokens";
import { createDb } from "@virta/schema/db";
import { findMcpCredential, mcpResourceUrl } from "@virta/schema/oauth";
import { Redis } from "ioredis";
import { createBearerAuthenticate, protectedResourceMetadata } from "./auth";
import { clientAddress } from "./client-address";
import { ConfigError, loadConfig } from "./config";
import { createServer } from "./server";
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
  createServer({
    allowedHosts: config.MCP_ALLOWED_HOSTS,
    authenticate: createBearerAuthenticate({ resource, verifier, clientKey }),
    resourceMetadata: protectedResourceMetadata({
      resource,
      authorizationServer: config.API_URL.replace(/\/+$/, ""),
    }),
  }).listen(config.MCP_PORT, "0.0.0.0");
}

try {
  bootstrap();
} catch (error) {
  fail(error);
}
