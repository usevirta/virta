import { describe, expect, it } from "vitest";
import { loadConfig } from "./config";

const base = { DATABASE_URL: "postgres://db", REDIS_URL: "redis://redis", API_URL: "http://api" };

describe("MCP configuration", () => {
  it("trusts no proxy by default", () => {
    const { MCP_TRUSTED_PROXIES: proxies } = loadConfig(base);
    expect(proxies.check("10.0.0.1", "ipv4")).toBe(false);
  });

  it("reads trusted proxies as addresses and ranges", () => {
    const { MCP_TRUSTED_PROXIES: proxies } = loadConfig({
      ...base,
      MCP_TRUSTED_PROXIES: "10.0.0.0/8, 192.168.1.5,fd00::/8",
    });
    expect(proxies.check("10.1.2.3", "ipv4")).toBe(true);
    expect(proxies.check("192.168.1.5", "ipv4")).toBe(true);
    expect(proxies.check("192.168.1.6", "ipv4")).toBe(false);
    expect(proxies.check("fd00::1", "ipv6")).toBe(true);
  });

  it("refuses an entry that is not an address or range", () => {
    expect(() => loadConfig({ ...base, MCP_TRUSTED_PROXIES: "proxy.internal" })).toThrow(
      /MCP_TRUSTED_PROXIES/,
    );
  });

  it("refuses a short agent credential", () => {
    expect(() => loadConfig({ ...base, COLLAB_AGENT_TOKEN: "short" })).toThrow(
      /COLLAB_AGENT_TOKEN/,
    );
  });
});
