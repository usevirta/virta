import { describe, expect, it } from "vitest";
import { z } from "zod";
import { defineTool, ToolRegistry, type McpActor } from "./registry";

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

  it("answers an unknown tool with not_found", async () => {
    expect((await new ToolRegistry().call("nope", {}, actor)).structuredContent).toMatchObject({
      code: "not_found",
    });
  });
});
