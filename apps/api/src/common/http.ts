import { WsAdapter } from "@nestjs/platform-ws";
import type { Config } from "../config/config";
import type { NestExpressApplication } from "@nestjs/platform-express";

/** HTTP settings shared by the server entry point and integration tests. */
export function configureHttp(app: NestExpressApplication, config: Config): void {
  app.set("trust proxy", config.TRUST_PROXY);
  app.enableCors({ origin: new URL(config.WEB_URL).origin, credentials: true });
  // WebSocket gateways (notifications) share the HTTP server and port.
  app.useWebSocketAdapter(new WsAdapter(app));
}
