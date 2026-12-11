import { describe, expect, it } from "vitest";
import { effectiveScopes, MCP_SCOPES } from "./mcp-scopes";

describe("effectiveScopes", () => {
  it("keeps every granted scope for roles that may edit", () => {
    expect(effectiveScopes(MCP_SCOPES, "editor")).toEqual([...MCP_SCOPES]);
    expect(effectiveScopes(["write", "read"], "admin")).toEqual(["read", "write"]);
  });

  it("drops what the current role no longer allows", () => {
    expect(effectiveScopes(MCP_SCOPES, "viewer")).toEqual(["read", "comment"]);
    expect(effectiveScopes(["write", "lock"], "viewer")).toEqual([]);
    expect(effectiveScopes(MCP_SCOPES, "guest-view")).toEqual(["read"]);
  });

  it("ignores names that are not scopes", () => {
    expect(effectiveScopes(["read", "admin"], "editor")).toEqual(["read"]);
  });
});
