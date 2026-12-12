import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  canonicalResourceUrl,
  generateOAuthSecret,
  hashOAuthSecret,
  mcpResourceUrl,
  verifyPkceS256,
} from "./index";

const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const challenge = createHash("sha256").update(verifier).digest("base64url");

describe("PKCE S256", () => {
  it("accepts the verifier that hashes to the challenge", () => {
    expect(verifyPkceS256(verifier, challenge)).toBe(true);
  });

  it("rejects another verifier, a plain challenge and malformed values", () => {
    expect(verifyPkceS256(`${verifier.slice(0, -1)}A`, challenge)).toBe(false);
    expect(verifyPkceS256(verifier, verifier)).toBe(false);
    expect(verifyPkceS256("short", challenge)).toBe(false);
    expect(verifyPkceS256(`${verifier}!`, challenge)).toBe(false);
    expect(verifyPkceS256(verifier, "")).toBe(false);
  });
});

describe("resource indicators", () => {
  it("canonicalizes scheme and host case and the trailing slash", () => {
    expect(canonicalResourceUrl("HTTPS://MCP.Example.com/mcp/")).toBe(
      "https://mcp.example.com/mcp",
    );
    expect(canonicalResourceUrl("https://mcp.example.com/")).toBe("https://mcp.example.com");
    expect(canonicalResourceUrl("http://localhost:3103/mcp")).toBe("http://localhost:3103/mcp");
  });

  it("refuses fragments, queries, credentials and other schemes", () => {
    expect(canonicalResourceUrl("https://mcp.example.com/mcp#x")).toBeNull();
    expect(canonicalResourceUrl("https://mcp.example.com/mcp?a=1")).toBeNull();
    expect(canonicalResourceUrl("https://u:p@mcp.example.com/mcp")).toBeNull();
    expect(canonicalResourceUrl("ftp://mcp.example.com/mcp")).toBeNull();
    expect(canonicalResourceUrl("mcp.example.com")).toBeNull();
  });

  it("derives the MCP endpoint from the server URL", () => {
    expect(mcpResourceUrl("http://localhost:3103")).toBe("http://localhost:3103/mcp");
    expect(mcpResourceUrl("https://example.com/agents/")).toBe("https://example.com/agents/mcp");
  });
});

describe("token secrets", () => {
  it("generates prefixed secrets and keeps only their digest", () => {
    const access = generateOAuthSecret("access");
    const refresh = generateOAuthSecret("refresh");
    expect(access.secret).toMatch(/^vat_[A-Za-z0-9_-]{43}$/);
    expect(refresh.secret).toMatch(/^vrf_[A-Za-z0-9_-]{43}$/);
    expect(access.hash).toBe(hashOAuthSecret(access.secret));
    expect(access.hash).not.toContain(access.secret);
  });
});
