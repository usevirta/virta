import { hostHeaderValidation, originValidation, toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import type { McpActor, ToolRegistry } from "./tools/registry";
import type { IncomingMessage, ServerResponse } from "node:http";

/** Resolves the caller of a request from its credentials; null when there are none or they fail. */
export type Authenticate = (req: IncomingMessage) => Promise<McpActor | null>;

export type McpTransportOptions = {
  registry: ToolRegistry;
  authenticate: Authenticate;
  /** Hostnames accepted in `Host` and `Origin` (DNS rebinding protection). */
  allowedHosts: string[];
  version: string;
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
      const actor = await options.authenticate(req);
      // The Node adapter forwards `req.auth` to the handler as `authInfo`.
      (req as IncomingMessage & { auth?: AuthInfo }).auth = actor ? toAuthInfo(actor) : undefined;
      await nodeHandler(req, res);
    },
    close: () => handler.close(),
  };
}
