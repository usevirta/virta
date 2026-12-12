import { WsAdapter } from "@nestjs/platform-ws";
import { limitRegistrationBody, MAX_REGISTRATION_BYTES } from "../oauth-server/registration-body";
import type { Config } from "../config/config";
import type { CorsOptionsDelegate } from "@nestjs/common/interfaces/external/cors-options.interface";
import type { NestExpressApplication } from "@nestjs/platform-express";

/**
 * Endpoints MCP clients call from anywhere, browsers included: they carry no cookies, so any
 * origin may call them, preflight and request alike.
 */
const OPEN_PATHS = new Set([
  "/.well-known/oauth-authorization-server",
  "/oauth/token",
  "/oauth/revoke",
  "/oauth/register",
]);

/** CORS: open for the OAuth client endpoints, the web app's origin with cookies elsewhere. */
export function corsFor(webUrl: string): CorsOptionsDelegate<{ url?: string }> {
  const webOrigin = new URL(webUrl).origin;
  return (req, callback) => {
    const path = new URL(req.url ?? "/", "http://api.local").pathname;
    callback(
      null,
      OPEN_PATHS.has(path)
        ? { origin: "*", credentials: false, methods: ["GET", "POST", "OPTIONS"], maxAge: 600 }
        : { origin: webOrigin, credentials: true },
    );
  };
}

/** HTTP settings shared by the server entry point and integration tests. */
export function configureHttp(app: NestExpressApplication, config: Config): void {
  app.set("trust proxy", config.TRUST_PROXY);
  app.enableCors(corsFor(config.WEB_URL));
  // Before the JSON parser (registered at init): the body limit applies while reading.
  app.use("/oauth/register", limitRegistrationBody(MAX_REGISTRATION_BYTES));
  // A replay can include a 256 KiB take, the base actions and the displayed frame.
  app.useBodyParser("json", {
    type: (req) =>
      req.method === "POST" &&
      /^\/agent-actions\/[^/]+\/snapshot\.replay\/?$/i.test(req.url?.split("?")[0] ?? "") &&
      /^application\/json(?:;|$)/i.test(req.headers["content-type"] ?? ""),
    limit: "1mb",
  });
  // Verify signed deliveries over the exact bytes before decoding any JSON.
  app.useBodyParser("raw", {
    type: (req) => req.url?.split("?")[0] === "/git/github/webhook",
    limit: "2mb",
    inflate: false,
  });
  // Nest skips its default JSON parser when a jsonParser is already registered.
  app.useBodyParser("json");
  // WebSocket gateways (notifications) share the HTTP server and port.
  app.useWebSocketAdapter(new WsAdapter(app));
}
