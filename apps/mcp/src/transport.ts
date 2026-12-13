import { randomUUID } from "node:crypto";
import { hostHeaderValidation, originValidation, toNodeHandler } from "@modelcontextprotocol/node";
import {
  createMcpHandler,
  DEFAULT_MAX_REQUEST_BODY_SIZE,
  isInitializeRequest,
  isLegacyRequest,
  McpServer,
  WebStandardStreamableHTTPServerTransport,
  type AuthInfo,
  type McpHandlerRequestOptions,
} from "@modelcontextprotocol/server";
import { insufficientScopeChallenge, McpAuthChallenge } from "./auth";
import type { McpActor, ToolRegistry } from "./tools/registry";
import type { IncomingMessage, ServerResponse } from "node:http";

/**
 * Resolves the caller of a request from its credentials. Throws `McpAuthChallenge` to answer
 * at the HTTP level (401, 429); null leaves the request anonymous (every tool call is refused).
 */
export type Authenticate = (req: IncomingMessage) => Promise<McpActor | null>;

export type McpTransportOptions = {
  registry: ToolRegistry;
  authenticate: Authenticate;
  /** Hostnames accepted in `Host` and `Origin` (DNS rebinding protection). */
  allowedHosts: string[];
  version: string;
  /** The protected resource (canonical endpoint URL): scope challenges point at its metadata. */
  resource?: string;
  /** A legacy client session without requests for this long ends. */
  clientSessionIdleMs?: number;
  /** A legacy client session ended (closed by the client, idle, or shut down). */
  onClientSessionClosed?: (mcpSessionId: string) => void;
  onError?: (error: Error) => void;
};

export type McpTransport = {
  handle: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  close: () => Promise<void>;
};

const ACTOR_KEY = "virtaActor";

function toAuthInfo(actor: McpActor): AuthInfo {
  // Only the credential id is exposed to the SDK as its token.
  return {
    token: actor.credentialId,
    clientId: actor.credentialId,
    scopes: [...actor.scopes],
    extra: { [ACTOR_KEY]: actor },
  };
}

function actorOf(authInfo: AuthInfo | undefined): McpActor | null {
  return (authInfo?.extra?.[ACTOR_KEY] as McpActor | undefined) ?? null;
}

type BodyResult = { ok: true; value: unknown } | { ok: false; status: 400 | 413 };

/** Reads and parses a JSON-RPC POST body, within the SDK's own size limit. */
async function readJson(req: IncomingMessage): Promise<BodyResult> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > DEFAULT_MAX_REQUEST_BODY_SIZE) return { ok: false, status: 413 };
    chunks.push(chunk);
  }
  try {
    return { ok: true, value: JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown };
  } catch {
    return { ok: false, status: 400 };
  }
}

const DEFAULT_CLIENT_SESSION_IDLE_MS = 30 * 60_000;

const jsonRpcError = (status: number, code: number, message: string) =>
  Response.json({ jsonrpc: "2.0", id: null, error: { code, message } }, { status });

type ClientSession = {
  transport: WebStandardStreamableHTTPServerTransport;
  /**
   * The credential that opened it (null: anonymous, every tool call is refused): no other
   * credential may use the session.
   */
  credentialId: string | null;
  idle: NodeJS.Timeout | null;
};

/**
 * Sessions of legacy (2025-era) clients, which the server identifies with `Mcp-Session-Id`: each
 * client connection is a separate actor even when clients share a credential (its agent
 * sessions are keyed by it). The 2026 protocol is stateless and has no such identity.
 */
class ClientSessions {
  private readonly sessions = new Map<string, ClientSession>();

  constructor(
    private readonly options: McpTransportOptions,
    private readonly serverFor: () => McpServer,
  ) {}

  async fetch(request: Request, options: McpHandlerRequestOptions = {}): Promise<Response> {
    const actor = actorOf(options.authInfo);
    const id = request.headers.get("mcp-session-id");
    if (id !== null) {
      const session = this.sessions.get(id);
      // A session presented with another credential is as unknown as an expired one.
      if (!session || session.credentialId !== (actor?.credentialId ?? null)) {
        return jsonRpcError(404, -32001, "Session not found");
      }
      this.touch(id, session);
      return session.transport.handleRequest(request, options);
    }
    if (request.method !== "POST" || !isInitializeRequest(options.parsedBody)) {
      return jsonRpcError(400, -32000, "Bad Request: No valid session ID provided");
    }
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (sessionId) => {
        const session = { transport, credentialId: actor?.credentialId ?? null, idle: null };
        this.sessions.set(sessionId, session);
        this.touch(sessionId, session);
      },
      onsessionclosed: (sessionId) => {
        this.forget(sessionId);
      },
    });
    transport.onclose = () => {
      if (transport.sessionId !== undefined) this.forget(transport.sessionId);
    };
    await this.serverFor().connect(transport);
    return transport.handleRequest(request, options);
  }

  async close(): Promise<void> {
    await Promise.allSettled([...this.sessions.values()].map(({ transport }) => transport.close()));
  }

  private touch(id: string, session: ClientSession): void {
    if (session.idle) clearTimeout(session.idle);
    session.idle = setTimeout(() => {
      void session.transport.close();
      this.forget(id);
    }, this.options.clientSessionIdleMs ?? DEFAULT_CLIENT_SESSION_IDLE_MS);
    session.idle.unref();
  }

  private forget(id: string): void {
    const session = this.sessions.get(id);
    if (!session) return;
    if (session.idle) clearTimeout(session.idle);
    this.sessions.delete(id);
    this.options.onClientSessionClosed?.(id);
  }
}

function writeChallenge(res: ServerResponse, challenge: McpAuthChallenge): void {
  res.writeHead(challenge.status, { ...challenge.headers, "content-type": "application/json" });
  res.end(JSON.stringify(challenge.body));
}

/**
 * Streamable HTTP endpoint (MCP TypeScript SDK v2). The 2026 protocol is stateless: every
 * request builds a server with the registry's tools. Legacy (2025-era) clients get a session
 * (`Mcp-Session-Id`) bound to the credential that opened it. Either way the caller is the
 * request's authenticated actor, resolved for every call.
 */
export function createMcpTransport(options: McpTransportOptions): McpTransport {
  const serverFor = () => {
    const server = new McpServer({ name: "virta", version: options.version });
    options.registry.install(server, (ctx) => actorOf(ctx.http?.authInfo));
    return server;
  };
  const modern = createMcpHandler(serverFor, {
    legacy: "reject",
    ...(options.onError ? { onerror: options.onError } : {}),
  });
  const legacy = new ClientSessions(options, serverFor);
  const nodeHandler = toNodeHandler(
    {
      fetch: async (request, requestOptions) =>
        (await isLegacyRequest(request, requestOptions?.parsedBody))
          ? legacy.fetch(request, requestOptions)
          : modern.fetch(request, requestOptions),
    },
    options.onError ? { onerror: options.onError } : {},
  );
  const validateHost = hostHeaderValidation(options.allowedHosts);
  const validateOrigin = originValidation(options.allowedHosts);

  return {
    async handle(req, res) {
      if (!validateHost(req, res) || !validateOrigin(req, res)) return;
      let actor: McpActor | null;
      try {
        actor = await options.authenticate(req);
      } catch (error) {
        if (!(error instanceof McpAuthChallenge)) throw error;
        writeChallenge(res, error);
        return;
      }
      // The Node adapter forwards `req.auth` to the handler as `authInfo`.
      (req as IncomingMessage & { auth?: AuthInfo }).auth = actor ? toAuthInfo(actor) : undefined;
      if (req.method !== "POST") {
        await nodeHandler(req, res);
        return;
      }
      // The body is read once here: routing (protocol era) and scope checks need it.
      const body = await readJson(req);
      if (body.ok) {
        // JSON-RPC methods of the request, for the request log line.
        const entries: unknown[] = Array.isArray(body.value) ? body.value : [body.value];
        (req as IncomingMessage & { rpcMethods?: string }).rpcMethods = entries
          .map((entry) => {
            const method = (entry as { method?: unknown } | null)?.method;
            return typeof method === "string" ? method : "response";
          })
          .join(",");
      }
      if (!body.ok) {
        res.writeHead(body.status, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: null,
            error:
              body.status === 413
                ? { code: -32600, message: "Request body too large" }
                : { code: -32700, message: "Parse error" },
          }),
        );
        return;
      }
      // A call needing a scope the token lacks is answered at the HTTP level (403 with a
      // scope challenge) so the client can step up, before any MCP processing.
      const missing = actor ? options.registry.missingScope(body.value, actor.scopes) : null;
      if (actor && missing !== null && options.resource !== undefined) {
        writeChallenge(res, insufficientScopeChallenge(options.resource, actor.scopes, missing));
        return;
      }
      await nodeHandler(req, res, body.value);
    },
    close: async () => {
      await legacy.close();
      await modern.close();
    },
  };
}
