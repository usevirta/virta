import { describe, expect, it } from "vitest";
import { effectiveScopes, MCP_SCOPES, withImpliedScopes } from "./mcp-scopes";

describe("effectiveScopes", () => {
  it("keeps every granted scope for roles that may edit", () => {
    expect(effectiveScopes(MCP_SCOPES, "editor")).toEqual([...MCP_SCOPES]);
    expect(effectiveScopes(["write", "read"], "admin")).toEqual(["read", "write"]);
  });

  it("drops what the current role no longer allows", () => {
    expect(effectiveScopes(MCP_SCOPES, "viewer")).toEqual(["read", "comment"]);
    expect(effectiveScopes(["write", "lock"], "viewer")).toEqual(["read"]);
    expect(effectiveScopes(MCP_SCOPES, "guest-view")).toEqual(["read"]);
  });

  it("implies read for every credential", () => {
    expect(withImpliedScopes(["write"])).toEqual(["read", "write"]);
    expect(withImpliedScopes([])).toEqual(["read"]);
    expect(effectiveScopes(["comment"], "editor")).toEqual(["read", "comment"]);
  });

  it("ignores names that are not scopes", () => {
    expect(effectiveScopes(["read", "admin"], "editor")).toEqual(["read"]);
  });
});
