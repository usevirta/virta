import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const compose = readFileSync(resolve(import.meta.dirname, "../docker-compose.yml"), "utf8");

describe("public MCP URL", () => {
  it("is the same for the web app's MCP access tab and the services (issuer resource)", () => {
    const services = /^\s+MCP_URL:\s*(\S+)\s*$/m.exec(compose)?.[1];
    const web = /^\s+VITE_MCP_URL:\s*(\S+)\s*$/m.exec(compose)?.[1];
    expect(services).toBeDefined();
    expect(web).toBe(services);
  });
});

describe("MCP service environment", () => {
  const service = /^ {2}mcp:\n([\s\S]*?)(?=^ {2}\S)/m.exec(compose)?.[1] ?? "";

  it("passes the trusted proxies and the agent-only collab credential, not the service token", () => {
    expect(service).toContain("MCP_TRUSTED_PROXIES: ${MCP_TRUSTED_PROXIES:-}");
    expect(service).toContain("COLLAB_AGENT_TOKEN: ${COLLAB_AGENT_TOKEN:-}");
    expect(service).not.toContain("COLLAB_SERVICE_TOKEN");
  });
});
