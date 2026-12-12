import { createServer, type IncomingMessage, type Server } from "node:http";
import { Hocuspocus, type Extension } from "@hocuspocus/server";
import { WebSocketServer, type RawData, type WebSocket } from "ws";
import {
  authDepsFrom,
  createAuthenticator,
  isAllowedOrigin,
  type AuthDeps,
  type ConnectionContext,
} from "./auth";
import {
  assertHocuspocusInternals,
  pendingAddress,
  type ClientConnection,
} from "./hocuspocus-internals";
import { schemaVersionGuard } from "./schema-version-guard";
import { SocketGate } from "./socket-gate";
import type { AccessRevalidation } from "./access-revalidation";
import type { Config } from "./config";
import type { LockEnforcement } from "./lock-enforcement";
import type { AddressInfo } from "node:net";

export type CollabServerOptions = {
  config: Pick<
    Config,
    | "WEB_URL"
    | "SESSION_COOKIE_SECURE"
    | "SESSION_TTL_SECONDS"
    | "SESSION_ABSOLUTE_TTL"
    | "COLLAB_SERVICE_TOKEN"
    | "COLLAB_AGENT_TOKEN"
    | "COLLAB_MAX_MESSAGE_BYTES"
  >;
  db: AuthDeps["db"];
  redis: AuthDeps["redis"];
  /**
   * Document lifecycle extensions. Persistence (M0-24) plugs in here; without it documents live
   * in memory only and are dropped when the last connection closes.
   */
  extensions?: Extension<ConnectionContext>[];
  /** Lock enforcement on page and component sources (lock-enforcement.ts); always required. */
  locks: LockEnforcement;
  /** Re-authorization of open connections (access-revalidation.ts); always required. */
  access: AccessRevalidation;
  /**
   * Frames answering a client message on arrival instead of processing it, or null to process it
   * (persistence backpressure: updates of a document that refuses them never reach Hocuspocus).
   */
  refuseOnArrival?: (data: Uint8Array) => Uint8Array[] | null;
};

export type CollabServer = {
  httpServer: Server;
  hocuspocus: Hocuspocus<ConnectionContext>;
  listen(port: number, host?: string): Promise<AddressInfo>;
  /** Closes every connection, runs the `onDestroy` hooks and stops listening. */
  close(): Promise<void>;
};

function logError(message: string, error: unknown): void {
  const detail = error instanceof Error ? error.message : String(error);
  process.stderr.write(
    `${JSON.stringify({ level: "error", time: new Date().toISOString(), message, error: detail })}\n`,
  );
}

/** Hocuspocus reads only headers and query parameters from the upgrade request. */
function toWebRequest(req: IncomingMessage): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
  }
  return new Request(new URL(req.url ?? "/", "http://collab.invalid"), { headers });
}

function toBytes(data: RawData): Uint8Array {
  if (Array.isArray(data)) return Buffer.concat(data);
  return data instanceof ArrayBuffer ? new Uint8Array(data) : data;
}

/**
 * Standalone collab server: a plain HTTP server for `/health` and WebSocket upgrades handed to
 * Hocuspocus. Every document connection is authorized by `onAuthenticate` (see auth.ts).
 */
export function createCollabServer(options: CollabServerOptions): CollabServer {
  const { config, locks, access } = options;
  const authenticate = createAuthenticator(authDepsFrom(config, options.db, options.redis));
  const clients = new WeakMap<SocketGate, ClientConnection>();
  const hocuspocus = new Hocuspocus<ConnectionContext>({
    quiet: true,
    extensions: [
      ...(options.extensions ?? []),
      schemaVersionGuard,
      locks.extension,
      access.extension,
    ],
    onAuthenticate: async (payload) => {
      const { gate } = payload.context;
      const client = gate && clients.get(gate);
      if (!gate || !client) throw new Error("Connection without an output gate");
      // Taken before authorizing: an access event arriving meanwhile holds the document until a
      // new check decides (access-revalidation.ts).
      const opening = access.opening();
      const context = await authenticate(payload);
      await locks.authorize(context, payload.connectionConfig);
      return access.register(context, {
        ...opening,
        config: payload.connectionConfig,
        gate,
        address: pendingAddress(client, payload.connectionConfig),
      });
    },
  });
  // Access revocation relies on Hocuspocus internals (hocuspocus-internals.ts): refuse to start
  // when they are not what it expects.
  assertHocuspocusInternals(hocuspocus);

  const httpServer = createServer((req, res) => {
    if (req.url === "/health" && (req.method === "GET" || req.method === "HEAD")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }
    res.writeHead(404).end();
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: config.COLLAB_MAX_MESSAGE_BYTES });

  const attach = (ws: WebSocket, req: IncomingMessage) => {
    const gate = new SocketGate(ws);
    const defaults: Partial<ConnectionContext> = { gate };
    const client = hocuspocus.handleConnection(
      gate,
      toWebRequest(req),
      defaults as ConnectionContext,
    );
    clients.set(gate, client);
    ws.on("message", (data) => {
      const bytes = toBytes(data);
      const refusal = options.refuseOnArrival?.(bytes) ?? null;
      if (refusal === null) client.handleMessage(bytes);
      else for (const frame of refusal) gate.send(frame);
    });
    ws.on("close", (code, reason) => {
      client.handleClose({ code, reason: reason.toString() });
    });
    ws.on("error", (error) => logError("WebSocket error", error));
  };

  httpServer.on("upgrade", (req, socket, head) => {
    if (!isAllowedOrigin(req.headers.origin, config.WEB_URL)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => attach(ws, req));
  });

  return {
    httpServer,
    hocuspocus,
    listen: (port, host = "0.0.0.0") =>
      new Promise((resolve, reject) => {
        httpServer.once("error", reject);
        httpServer.listen(port, host, () => {
          httpServer.off("error", reject);
          resolve(httpServer.address() as AddressInfo);
        });
      }),
    close: async () => {
      hocuspocus.closeConnections();
      hocuspocus.flushPendingStores();
      for (const ws of wss.clients) ws.terminate();
      await hocuspocus.hooks("onDestroy", { instance: hocuspocus });
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
      if (httpServer.listening) {
        await new Promise<void>((resolve, reject) => {
          httpServer.close((error) => (error ? reject(error) : resolve()));
        });
      }
    },
  };
}
