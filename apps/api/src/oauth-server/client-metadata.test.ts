import { createServer, request as httpRequest, type Server, type ServerResponse } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createClientMetadataResolver,
  fetchPublicJson,
  isAllowedRedirectUri,
  isClientIdUrl,
  isPublicAddress,
  parseClientMetadata,
  redirectUriMatches,
} from "./client-metadata";
import { OAuthProtocolError } from "./oauth-errors";
import type { AddressInfo } from "node:net";

const ID = "https://client.example/oauth/metadata.json";
const document = {
  client_id: ID,
  client_name: "Desk Agent",
  redirect_uris: ["http://localhost:3000/callback", "https://app.example/cb"],
  token_endpoint_auth_method: "none",
};

function memoryCache() {
  const entries = new Map<string, string>();
  return {
    entries,
    get: (key: string) => Promise.resolve(entries.get(key) ?? null),
    set: (key: string, value: string) => {
      entries.set(key, value);
      return Promise.resolve("OK");
    },
  };
}

describe("client ids and redirect URIs", () => {
  it("accepts only HTTPS metadata URLs with a path", () => {
    expect(isClientIdUrl(ID)).toBe(true);
    expect(isClientIdUrl("https://client.example/")).toBe(false);
    expect(isClientIdUrl("http://client.example/meta.json")).toBe(false);
    expect(isClientIdUrl("https://client.example/meta.json#x")).toBe(false);
    expect(isClientIdUrl("https://u:p@client.example/meta.json")).toBe(false);
    expect(isClientIdUrl("desk-agent")).toBe(false);
  });

  it("allows HTTPS redirects and plain HTTP only on loopback hosts", () => {
    expect(isAllowedRedirectUri("https://app.example/cb")).toBe(true);
    expect(isAllowedRedirectUri("http://127.0.0.1:4000/cb")).toBe(true);
    expect(isAllowedRedirectUri("http://localhost/cb")).toBe(true);
    expect(isAllowedRedirectUri("http://app.example/cb")).toBe(false);
    expect(isAllowedRedirectUri("https://app.example/cb#frag")).toBe(false);
    expect(isAllowedRedirectUri("javascript:alert(1)")).toBe(false);
  });

  it("lets a loopback redirect URI use any port and nothing else vary", () => {
    expect(redirectUriMatches("http://localhost/callback", "http://localhost:53123/callback")).toBe(
      true,
    );
    expect(redirectUriMatches("http://127.0.0.1/callback", "http://127.0.0.1:8080/callback")).toBe(
      true,
    );
    expect(redirectUriMatches("http://127.0.0.1:4000/cb", "http://127.0.0.1:5000/cb")).toBe(true);
    expect(redirectUriMatches("https://app.example/cb", "https://app.example/cb")).toBe(true);
    expect(redirectUriMatches("http://localhost/callback", "http://localhost:53123/other")).toBe(
      false,
    );
    expect(redirectUriMatches("http://localhost/callback", "http://127.0.0.1:53123/callback")).toBe(
      false,
    );
    expect(redirectUriMatches("http://localhost/callback", "http://localhost:1/callback?x=1")).toBe(
      false,
    );
    expect(redirectUriMatches("http://localhost/callback", "https://localhost:1/callback")).toBe(
      false,
    );
    expect(redirectUriMatches("https://app.example/cb", "https://app.example:8443/cb")).toBe(false);
    expect(
      redirectUriMatches("http://localhost/callback", "http://user@localhost:1/callback"),
    ).toBe(false);
  });
});

describe("metadata documents", () => {
  it("parses a valid document", () => {
    expect(parseClientMetadata(ID, document)).toEqual({
      clientId: ID,
      clientName: "Desk Agent",
      redirectUris: document.redirect_uris,
    });
  });

  it("accepts a client that prefers another auth method but supports none", () => {
    const chatgpt = {
      ...document,
      token_endpoint_auth_method: "private_key_jwt",
      token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
    };
    expect(parseClientMetadata(ID, chatgpt).clientName).toBe("Desk Agent");
  });

  it("rejects a mismatched client_id, confidential clients and bad redirect URIs", () => {
    for (const bad of [
      { ...document, client_id: "https://other.example/meta.json" },
      { ...document, token_endpoint_auth_method: "client_secret_basic" },
      { ...document, token_endpoint_auth_methods_supported: ["private_key_jwt"] },
      { ...document, redirect_uris: ["http://evil.example/cb"] },
      { ...document, redirect_uris: [] },
      { ...document, client_name: "" },
      "not json",
    ]) {
      expect(() => parseClientMetadata(ID, bad)).toThrow(OAuthProtocolError);
    }
  });

  it("fetches once, then serves the cache", async () => {
    const cache = memoryCache();
    const fetched: string[] = [];
    const resolver = createClientMetadataResolver(cache, (url) => {
      fetched.push(url);
      return Promise.resolve(document);
    });
    await resolver.resolve(ID);
    const again = await resolver.resolve(ID);
    expect(again.clientName).toBe("Desk Agent");
    expect(fetched).toEqual([ID]);
  });

  it("turns fetch failures and invalid ids into invalid_client without fetching", async () => {
    const fetched: string[] = [];
    const resolver = createClientMetadataResolver(memoryCache(), (url) => {
      fetched.push(url);
      return Promise.reject(new Error("down"));
    });
    await expect(resolver.resolve(ID)).rejects.toMatchObject({ error: "invalid_client" });
    await expect(resolver.resolve("http://127.0.0.1/meta.json")).rejects.toMatchObject({
      error: "invalid_client",
    });
    expect(fetched).toEqual([ID]);
  });
});

describe("server-side request forgery guard", () => {
  it("classifies private, loopback, link-local and reserved addresses", () => {
    for (const address of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.0.1",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "::1",
      "fd00::1",
      "fe80::1",
      "::ffff:127.0.0.1",
    ]) {
      expect(isPublicAddress(address), address).toBe(false);
    }
    expect(isPublicAddress("93.184.215.14")).toBe(true);
    expect(isPublicAddress("2606:4700::1111")).toBe(true);
  });

  it("refuses to connect to a host that resolves to a private address", async () => {
    await expect(fetchPublicJson("https://127.0.0.1/meta.json")).rejects.toThrow(
      /not a public address/,
    );
    await expect(fetchPublicJson("https://localhost/meta.json")).rejects.toThrow(
      /not a public address/,
    );
  });
});

describe("metadata fetch limits", () => {
  const servers: Server[] = [];
  afterEach(() => {
    for (const server of servers.splice(0)) server.close();
  });

  async function serve(handler: (res: ServerResponse) => void): Promise<string> {
    const server = createServer((_req, res) => {
      handler(res);
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/meta.json`;
  }

  const local = { request: httpRequest, isAllowedAddress: () => true };

  it("gives up at the deadline even while the body keeps trickling in", async () => {
    const url = await serve((res) => {
      res.writeHead(200, { "content-type": "application/json" });
      const timer = setInterval(() => res.write(" "), 20);
      res.on("close", () => clearInterval(timer));
    });
    const started = Date.now();
    await expect(fetchPublicJson(url, { ...local, deadlineMs: 200 })).rejects.toThrow(/timed out/);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("drops an error answer without reading its body", async () => {
    let closed = false;
    const url = await serve((res) => {
      res.writeHead(500);
      const timer = setInterval(() => res.write("x".repeat(1024)), 10);
      res.on("close", () => {
        closed = true;
        clearInterval(timer);
      });
    });
    await expect(fetchPublicJson(url, { ...local, deadlineMs: 2000 })).rejects.toThrow(/500/);
    await vi.waitFor(() => expect(closed).toBe(true));
  });

  it("stops reading past the size limit", async () => {
    const url = await serve((res) => {
      res.writeHead(200);
      res.end(JSON.stringify({ padding: "x".repeat(4096) }));
    });
    await expect(fetchPublicJson(url, { ...local, maxBytes: 1024 })).rejects.toThrow(/too large/);
  });
});
