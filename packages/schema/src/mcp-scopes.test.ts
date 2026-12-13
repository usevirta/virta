import { describe, expect, it } from "vitest";
import {
  DEFAULT_MCP_SCOPES,
  requiresOptIn,
  effectiveScopes,
  MCP_SCOPES,
  withImpliedScopes,
} from "./mcp-scopes";

describe("effectiveScopes", () => {
  it("defaults to read and requires explicit approval for every new permission", () => {
    expect(DEFAULT_MCP_SCOPES).toEqual(MCP_SCOPES);
    expect(MCP_SCOPES.filter(requiresOptIn)).toEqual([
      "projects",
      "guests",
      "shareLinks",
      "members",
      "overrides",
      "library",
      "libraryPublish",
      "export",
      "git",
    ]);
  });

  it("checks all scopes against the current role including project downgrades", () => {
    expect(effectiveScopes(MCP_SCOPES, "admin")).toEqual(MCP_SCOPES);
    expect(effectiveScopes(MCP_SCOPES, "editor")).toEqual(
      MCP_SCOPES.filter((s) => s !== "members" && s !== "overrides"),
    );
    expect(effectiveScopes(MCP_SCOPES, "guest-edit")).toEqual([
      "read",
      "write",
      "comment",
      "lock",
      "wireframe",
      "export",
    ]);
    expect(effectiveScopes(MCP_SCOPES, "guest-comment")).toEqual(["read", "comment"]);
    expect(effectiveScopes(["write", "read"], "admin")).toEqual(["read", "write"]);
  });

  it("drops what the current role no longer allows", () => {
    expect(effectiveScopes(MCP_SCOPES, "viewer")).toEqual(["read", "comment", "export"]);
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
