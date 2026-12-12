import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineResource, defineTool, ToolRegistry, type McpActor } from "./registry";

const actor: McpActor = {
  userId: "u1",
  workspaceId: "w1",
  scopes: ["read"],
  credentialId: "t1",
  credentialKind: "api_token",
  clientName: "Laptop",
};

const echo = defineTool({
  name: "stub.echo",
  title: "Echo",
  description: "Echo",
  input: z.object({ text: z.string() }),
  permission: "read",
  handler: ({ text }) => Promise.resolve({ content: [{ type: "text", text }] }),
});

describe("ToolRegistry", () => {
  it("requires every scope before dispatch and during step-up", async () => {
    const registry = new ToolRegistry().register({
      ...echo,
      permission: ["library", "libraryPublish"],
    });
    const message = { method: "tools/call", params: { name: echo.name } };
    expect(registry.missingScope(message, ["library"])).toBe("libraryPublish");
    expect(registry.missingScope(message, ["libraryPublish"])).toBe("library");
    expect(
      (await registry.call(echo.name, { text: "ok" }, { ...actor, scopes: ["library"] }))
        .structuredContent,
    ).toMatchObject({ code: "forbidden" });
    expect(
      (
        await registry.call(
          echo.name,
          { text: "ok" },
          { ...actor, scopes: ["library", "libraryPublish"] },
        )
      ).isError,
    ).toBeFalsy();
  });

  it("refuses a second tool with the same name", () => {
    const registry = new ToolRegistry().register(echo);
    expect(() => registry.register(echo)).toThrow(/already registered/);
  });

  it("runs the checks in order: caller, scope, input, then the handler", async () => {
    const registry = new ToolRegistry()
      .register(echo)
      .register({ ...echo, name: "stub.write", permission: "write" });
    expect((await registry.call("stub.echo", { text: 1 }, null)).structuredContent).toMatchObject({
      code: "unauthenticated",
    });
    expect((await registry.call("stub.write", { text: 1 }, actor)).structuredContent).toMatchObject(
      {
        code: "forbidden",
      },
    );
    expect((await registry.call("stub.echo", { text: 1 }, actor)).structuredContent).toMatchObject({
      code: "validation",
      issues: [{ path: ["text"] }],
    });
    expect(await registry.call("stub.echo", { text: "ok" }, actor)).toEqual({
      content: [{ type: "text", text: "ok" }],
    });
  });

  it("explains why project tools cannot open a session when disabled", async () => {
    const registry = new ToolRegistry().register({
      ...echo,
      handler: async (_, { session }) => {
        await session("p1");
        return { content: [] };
      },
    });
    expect(await registry.call("stub.echo", { text: "ok" }, actor)).toMatchObject({
      isError: true,
      structuredContent: {
        code: "conflict",
        message: "Agent sessions are disabled: COLLAB_AGENT_TOKEN is not configured",
      },
    });
  });

  it("answers an unknown tool with not_found", async () => {
    expect((await new ToolRegistry().call("nope", {}, actor)).structuredContent).toMatchObject({
      code: "not_found",
    });
  });

  it("asks for the read scope to list or read resources once any is registered", () => {
    const read = { jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri: "virta://x" } };
    const list = { jsonrpc: "2.0", id: 2, method: "resources/list" };
    expect(new ToolRegistry().missingScope(read, ["write"])).toBeNull();
    const registry = new ToolRegistry().registerResource(
      defineResource({
        name: "x",
        uri: "virta://x",
        title: "X",
        description: "X",
        mimeType: "application/json",
        variables: z.strictObject({}),
        read: (uri) => Promise.resolve([{ uri: uri.href, text: "{}" }]),
      }),
    );
    expect(registry.missingScope(read, ["write"])).toBe("read");
    expect(registry.missingScope([list], ["lock"])).toBe("read");
    expect(registry.missingScope(read, ["read"])).toBeNull();
  });

  it("refuses a second resource with the same URI or name", () => {
    const resource = defineResource({
      name: "x",
      uri: "virta://x",
      title: "X",
      description: "X",
      mimeType: "application/json",
      variables: z.strictObject({}),
      read: (uri) => Promise.resolve([{ uri: uri.href, text: "{}" }]),
    });
    const registry = new ToolRegistry().registerResource(resource);
    expect(() => registry.registerResource({ ...resource, name: "y" })).toThrow(/already/);
    expect(() => registry.registerResource({ ...resource, uri: "virta://y" })).toThrow(/already/);
  });
});
