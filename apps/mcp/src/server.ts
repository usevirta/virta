import { createServer as createHttpServer } from "node:http";
import { PROTECTED_RESOURCE_METADATA_PATH, type ProtectedResourceMetadata } from "./auth";
import { writeLog } from "./log";
import { ToolRegistry } from "./tools/registry";
import { createMcpTransport, type Authenticate } from "./transport";
import type { Server, ServerResponse } from "node:http";

export const MCP_PATH = "/mcp";
const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

export type McpServerOptions = {
  registry?: ToolRegistry;
  authenticate?: Authenticate;
  allowedHosts?: string[];
  version?: string;
  /** Served at the well-known metadata paths when the endpoint is OAuth protected. */
  resourceMetadata?: ProtectedResourceMetadata;
  /** A legacy client session without requests for this long ends. */
  clientSessionIdleMs?: number;
  /** A legacy client session ended: its agent sessions end too. */
  onClientSessionClosed?: (mcpSessionId: string) => void;
};

/** HTTP server of the MCP service: `/health` for probes and the MCP endpoint at `/mcp`. */
export function createServer(options: McpServerOptions = {}): Server {
  const onError = (error: Error) => {
    process.stderr.write(
      `${JSON.stringify({ level: "error", msg: "mcp request failed", err: error.message })}\n`,
    );
  };
  const transport = createMcpTransport({
    registry: options.registry ?? new ToolRegistry(),
    authenticate: options.authenticate ?? (() => Promise.resolve(null)),
    allowedHosts: options.allowedHosts ?? LOCAL_HOSTS,
    version: options.version ?? "0.0.0",
    ...(options.resourceMetadata ? { resource: options.resourceMetadata.resource } : {}),
    ...(options.clientSessionIdleMs ? { clientSessionIdleMs: options.clientSessionIdleMs } : {}),
    ...(options.onClientSessionClosed
      ? { onClientSessionClosed: options.onClientSessionClosed }
      : {}),
    onError,
  });
  const server = createHttpServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    if (path === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok" }));
      return;
    }
    const metadata = options.resourceMetadata;
    if (
      metadata &&
      (path === PROTECTED_RESOURCE_METADATA_PATH ||
        path === `${PROTECTED_RESOURCE_METADATA_PATH}${MCP_PATH}`)
    ) {
      // Public discovery document: any client origin may read it.
      const headers = {
        "access-control-allow-origin": "*",
        "access-control-allow-headers": "*",
        "access-control-allow-methods": "GET, OPTIONS",
      };
      if (req.method === "OPTIONS") {
        res.writeHead(204, headers).end();
        return;
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405, { ...headers, allow: "GET, OPTIONS" }).end();
        return;
      }
      res.writeHead(200, { ...headers, "content-type": "application/json" });
      res.end(JSON.stringify(metadata));
      return;
    }
    if (path === MCP_PATH) {
      const started = Date.now();
      // Size and head of the response body: shows JSON-RPC errors sent with an HTTP 200.
      let bytes = 0;
      let head = "";
      const sniff = (chunk: unknown) => {
        if (typeof chunk !== "string" && !(chunk instanceof Uint8Array)) return;
        const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        bytes += Buffer.byteLength(text);
        if (head.length < 300) head += text.slice(0, 300 - head.length);
      };
      const write = res.write.bind(res) as (...args: unknown[]) => boolean;
      const end = res.end.bind(res) as (...args: unknown[]) => ServerResponse;
      res.write = ((chunk: unknown, ...rest: unknown[]) => {
        sniff(chunk);
        return write(chunk, ...rest);
      }) as typeof res.write;
      res.end = ((chunk?: unknown, ...rest: unknown[]) => {
        if (typeof chunk !== "function") sniff(chunk);
        return end(chunk, ...rest);
      }) as typeof res.end;
      // One line per MCP request, without credentials or bodies: enough to trace client handshakes.
      res.on("finish", () => {
        writeLog({
          level: "info",
          message: "mcp request",
          method: req.method,
          status: res.statusCode,
          durationMs: Date.now() - started,
          bearer: req.headers.authorization !== undefined,
          session: req.headers["mcp-session-id"] !== undefined,
          protocol: req.headers["mcp-protocol-version"],
          challenge: res.getHeader("www-authenticate"),
          userAgent: req.headers["user-agent"],
          rpc: (req as typeof req & { rpcMethods?: string }).rpcMethods,
          bytes,
          head: head.includes('"error"') ? head : undefined,
        });
      });
      transport.handle(req, res).catch((error: unknown) => {
        onError(error instanceof Error ? error : new Error(String(error)));
        if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { code: "internal", message: "Internal error" } }));
      });
      return;
    }
    res.writeHead(404).end();
  });
  server.on("close", () => {
    void transport.close();
  });
  return server;
}
