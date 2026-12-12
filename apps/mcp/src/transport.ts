import { hostHeaderValidation, originValidation, toNodeHandler } from "@modelcontextprotocol/node";
import {
  createMcpHandler,
  DEFAULT_MAX_REQUEST_BODY_SIZE,
  McpServer,
  type AuthInfo,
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
  onError?: (error: Error) => void;
};

export type McpTransport = {
  handle: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  close: () => Promise<void>;
};

const ACTOR_KEY = "virtaActor";

function toAuthInfo(actor: McpActor): AuthInfo {
  // The secret never travels further than authentication: the SDK only sees the credential id.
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

function writeChallenge(res: ServerResponse, challenge: McpAuthChallenge): void {
  res.writeHead(challenge.status, { ...challenge.headers, "content-type": "application/json" });
  res.end(JSON.stringify(challenge.body));
}

/**
 * Streamable HTTP endpoint (MCP TypeScript SDK v2). Stateless: every request builds a server
 * with the registry's tools bound to the authenticated caller, so no state is shared between
 * callers. Legacy (2025-era) clients are served statelessly by the same handler.
 */
export function createMcpTransport(options: McpTransportOptions): McpTransport {
  const handler = createMcpHandler(
    ({ authInfo }) => {
      const server = new McpServer({ name: "virta", version: options.version });
      options.registry.install(server, actorOf(authInfo));
      return server;
    },
    options.onError ? { onerror: options.onError } : {},
  );
  const nodeHandler = toNodeHandler(handler, options.onError ? { onerror: options.onError } : {});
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
      if (!actor || req.method !== "POST" || options.resource === undefined) {
        await nodeHandler(req, res);
        return;
      }
      // A call needing a scope the token lacks is answered at the HTTP level (403 with a
      // scope challenge) so the client can step up, before any MCP processing.
      const body = await readJson(req);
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
      const missing = options.registry.missingScope(body.value, actor.scopes);
      if (missing !== null) {
        writeChallenge(res, insufficientScopeChallenge(options.resource, actor.scopes, missing));
        return;
      }
      await nodeHandler(req, res, body.value);
    },
    close: () => handler.close(),
  };
}
