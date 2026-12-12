import { DEFAULT_MCP_SCOPES, MCP_SCOPES } from "@virta/schema";
import { RateLimitedError } from "@virta/schema/errors";
import type { McpActor } from "./tools/registry";
import type { CredentialVerifier } from "@virta/schema/api-tokens";
import type { McpCredential } from "@virta/schema/oauth";
import type { IncomingMessage } from "node:http";

// Keep the request credential out of serialized actors, logs and project sessions.
const bearers = new WeakMap<McpActor, string>();
export function requestBearer(actor: McpActor) {
  return bearers.get(actor);
}

export const PROTECTED_RESOURCE_METADATA_PATH = "/.well-known/oauth-protected-resource";

/** OAuth 2.0 Protected Resource Metadata of the MCP endpoint (RFC 9728). */
export type ProtectedResourceMetadata = {
  resource: string;
  authorization_servers: string[];
  scopes_supported: string[];
  bearer_methods_supported: ["header"];
  resource_name: string;
};

export function protectedResourceMetadata(options: {
  resource: string;
  authorizationServer: string;
}): ProtectedResourceMetadata {
  return {
    resource: options.resource,
    authorization_servers: [options.authorizationServer],
    scopes_supported: [...MCP_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "Virta",
  };
}

/** Where the metadata of `resource` is served: the well-known path with the resource path. */
export function resourceMetadataUrl(resource: string): string {
  const url = new URL(resource);
  const path = url.pathname === "/" ? "" : url.pathname;
  return `${url.origin}${PROTECTED_RESOURCE_METADATA_PATH}${path}`;
}

/** An authentication failure answered at the HTTP level, before any MCP processing. */
export class McpAuthChallenge extends Error {
  constructor(
    readonly status: 401 | 403 | 429,
    readonly headers: Record<string, string>,
    readonly body: { error: string; error_description: string },
  ) {
    super(body.error_description);
    this.name = "McpAuthChallenge";
  }
}

const BEARER = /^Bearer\s+([\x21-\x7E]+)\s*$/i;

function quoted(value: string): string {
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

/**
 * 403 for a valid token lacking the scope a call needs (MCP scope challenge): the client may
 * ask the user for a token with the scopes it holds plus the missing one (step-up).
 */
export function insufficientScopeChallenge(
  resource: string,
  granted: readonly string[],
  required: string,
): McpAuthChallenge {
  const scope = MCP_SCOPES.filter((name) => name === required || granted.includes(name)).join(" ");
  return new McpAuthChallenge(
    403,
    {
      "www-authenticate": `Bearer error="insufficient_scope", scope=${quoted(scope)}, resource_metadata=${quoted(resourceMetadataUrl(resource))}`,
    },
    { error: "insufficient_scope", error_description: `The ${required} scope is required` },
  );
}

export type BearerAuthOptions = {
  /** Canonical URL of the MCP endpoint: the audience every OAuth token must be issued for. */
  resource: string;
  verifier: Pick<CredentialVerifier<McpCredential>, "verify">;
  /** Identifies the caller for the failure budget (its IP address by default). */
  clientKey?: (req: IncomingMessage) => string;
};

/**
 * Bearer authentication of the MCP endpoint: OAuth access tokens issued for this resource or
 * personal API tokens, in the `Authorization` header only. A request without a valid token gets
 * 401 with a `WWW-Authenticate` challenge pointing at the protected resource metadata.
 */
export function createBearerAuthenticate(
  options: BearerAuthOptions,
): (req: IncomingMessage) => Promise<McpActor> {
  const metadataUrl = resourceMetadataUrl(options.resource);
  const clientKey = options.clientKey ?? ((req) => req.socket.remoteAddress ?? "unknown");
  const challenge = (params: Record<string, string>, description: string) =>
    new McpAuthChallenge(
      401,
      {
        "www-authenticate": `Bearer ${Object.entries({
          ...params,
          resource_metadata: metadataUrl,
          scope: DEFAULT_MCP_SCOPES.join(" "),
        })
          .map(([key, value]) => `${key}=${quoted(value)}`)
          .join(", ")}`,
      },
      { error: params["error"] ?? "unauthorized", error_description: description },
    );

  return async (req) => {
    const header = req.headers.authorization;
    const match = header === undefined ? null : BEARER.exec(header);
    if (!match?.[1]) {
      throw header === undefined
        ? challenge({}, "Authorization required")
        : challenge({ error: "invalid_request" }, "Malformed Authorization header");
    }
    let credential: McpCredential | null;
    try {
      credential = await options.verifier.verify(match[1], clientKey(req));
    } catch (error) {
      if (error instanceof RateLimitedError) {
        throw new McpAuthChallenge(
          429,
          { "retry-after": String(error.retryAfterSeconds) },
          { error: "rate_limited", error_description: "Too many failed attempts" },
        );
      }
      throw error;
    }
    if (!credential) throw challenge({ error: "invalid_token" }, "Invalid or expired token");
    const actor: McpActor = {
      userId: credential.userId,
      workspaceId: credential.workspaceId,
      scopes: credential.scopes,
      credentialId: credential.credentialId,
      credentialKind: credential.kind,
      clientName: credential.clientName,
      ...(credential.tokenRowId === undefined ? {} : { tokenRowId: credential.tokenRowId }),
    };
    bearers.set(actor, match[1]);
    return actor;
  };
}
