import { RateLimitedError } from "@virta/schema/errors";
import { afterEach, describe, expect, it } from "vitest";
import { createBearerAuthenticate, protectedResourceMetadata, resourceMetadataUrl } from "./auth";
import { createServer } from "./server";
import type { McpCredential } from "@virta/schema/oauth";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

const RESOURCE = "http://127.0.0.1/mcp";
const METADATA_URL = "http://127.0.0.1/.well-known/oauth-protected-resource/mcp";

const credential: McpCredential = {
  kind: "oauth",
  credentialId: "grant-1",
  userId: "user-1",
  workspaceId: "ws-1",
  role: "editor",
  scopes: ["read", "write"],
  clientName: "Claude Code",
};

describe("resource metadata", () => {
  it("is served at the well-known path with the resource path inserted", () => {
    expect(resourceMetadataUrl("https://mcp.example.com/mcp")).toBe(
      "https://mcp.example.com/.well-known/oauth-protected-resource/mcp",
    );
    expect(resourceMetadataUrl("https://mcp.example.com")).toBe(
      "https://mcp.example.com/.well-known/oauth-protected-resource",
    );
  });

  it("names the resource, its authorization server and scopes", () => {
    expect(
      protectedResourceMetadata({ resource: RESOURCE, authorizationServer: "http://api.test" }),
    ).toEqual({
      resource: RESOURCE,
      authorization_servers: ["http://api.test"],
      scopes_supported: ["read", "write", "comment", "lock", "wireframe"],
      bearer_methods_supported: ["header"],
      resource_name: "Virta",
    });
  });
});

describe("bearer authentication over HTTP", () => {
  let server: Server | undefined;
  const seen: { secret: string; key: string }[] = [];

  afterEach(() => {
    server?.close();
    seen.length = 0;
  });

  async function start(verify: (secret: string) => Promise<McpCredential | null>) {
    server = createServer({
      authenticate: createBearerAuthenticate({
        resource: RESOURCE,
        verifier: {
          verify: (secret, key) => {
            seen.push({ secret, key });
            return verify(secret);
          },
        },
      }),
      resourceMetadata: protectedResourceMetadata({
        resource: RESOURCE,
        authorizationServer: "http://api.test",
      }),
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  const post = (base: string, headers: Record<string, string> = {}) =>
    fetch(`${base}/mcp`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json", ...headers },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });

  it("answers 401 with the resource metadata pointer when no token is sent", async () => {
    const base = await start(() => Promise.resolve(credential));
    const res = await post(base);
    expect(res.status).toBe(401);
    const header = res.headers.get("www-authenticate") ?? "";
    expect(header).toMatch(/^Bearer /);
    expect(header).toContain(`resource_metadata="${METADATA_URL}"`);
    expect(header).toContain('scope="read write comment lock wireframe"');
    expect(header).not.toContain("error=");
    expect(seen).toEqual([]);
  });

  it("answers 401 invalid_token for an unknown token", async () => {
    const base = await start(() => Promise.resolve(null));
    const res = await post(base, { authorization: "Bearer vat_nope" });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toContain('error="invalid_token"');
    expect(seen).toEqual([{ secret: "vat_nope", key: "127.0.0.1" }]);
  });

  it("refuses other schemes and malformed headers without a lookup", async () => {
    const base = await start(() => Promise.resolve(credential));
    for (const authorization of ["Basic dXNlcjpwYXNz", "Bearer", "Bearer a b"]) {
      const res = await post(base, { authorization });
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toContain('error="invalid_request"');
    }
    expect(seen).toEqual([]);
  });

  it("answers 429 with Retry-After once the failure budget is spent", async () => {
    const base = await start(() => Promise.reject(new RateLimitedError(42)));
    const res = await post(base, { authorization: "Bearer vat_x" });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("42");
  });

  it("passes a valid token on to the MCP handler", async () => {
    const base = await start(() => Promise.resolve(credential));
    const res = await post(base, { authorization: "Bearer vat_ok" });
    expect(res.status).not.toBe(401);
    expect(res.status).not.toBe(429);
  });

  it("serves the metadata at both well-known paths to any origin", async () => {
    const base = await start(() => Promise.resolve(null));
    for (const path of [
      "/.well-known/oauth-protected-resource/mcp",
      "/.well-known/oauth-protected-resource",
    ]) {
      const res = await fetch(`${base}${path}`, { headers: { origin: "https://elsewhere.test" } });
      expect(res.status).toBe(200);
      expect(res.headers.get("access-control-allow-origin")).toBe("*");
      expect(await res.json()).toMatchObject({ resource: RESOURCE });
    }
    const preflight = await fetch(`${base}/.well-known/oauth-protected-resource/mcp`, {
      method: "OPTIONS",
    });
    expect(preflight.status).toBe(204);
  });
});
