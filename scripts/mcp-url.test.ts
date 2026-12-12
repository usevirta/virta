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
