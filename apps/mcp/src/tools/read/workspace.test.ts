import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createBearerAuthenticate } from "../../auth";
import { ToolRegistry } from "../registry";
import { registerWorkspaceTools } from "./workspace";
import type { McpCredential } from "@virta/schema/oauth";
import type { IncomingMessage } from "node:http";

const credential: McpCredential = {
  userId: randomUUID(),
  workspaceId: randomUUID(),
  role: "admin",
  kind: "api_token",
  scopes: ["read", "members"],
  credentialId: randomUUID(),
  clientName: "Studio",
};
async function setup() {
  const request = vi.fn<typeof fetch>();
  const registry = new ToolRegistry();
  registerWorkspaceTools(registry, { apiUrl: "https://api.example/", request });
  const auth = createBearerAuthenticate({
    resource: "https://example/mcp",
    clientKey: () => "test",
    verifier: { verify: () => Promise.resolve(credential) },
  });
  const actor = await auth({ headers: { authorization: "Bearer test-only" } } as IncomingMessage);
  return { request, actor, registry };
}

it("forwards the request credential only to a typed route and preserves domain failures", async () => {
  const { request, actor, registry } = await setup();
  expect(JSON.stringify(actor)).not.toContain("test-only");
  const error = { code: "forbidden", message: "Workspace admin role required" };
  request.mockResolvedValueOnce(Response.json({ error }, { status: 403 }));
  const result = await registry.call("audit.list", { actorId: actor.userId }, actor);
  expect(result.structuredContent).toEqual(error);
  expect(request.mock.calls[0]?.[0]).toBe("https://api.example/agent-api/audit.list");
  expect(request.mock.calls[0]?.[1]).toMatchObject({
    redirect: "error",
    headers: { authorization: "Bearer test-only" },
  });
  expect(
    (await registry.call("member.list", { workspaceId: randomUUID() }, actor)).structuredContent,
  ).toMatchObject({ code: "validation" });
  expect((await registry.call("workspace.get", {}, { ...actor })).structuredContent).toMatchObject({
    code: "unauthenticated",
  });
  expect(request).toHaveBeenCalledTimes(1);
});

it("binds the cursor to the audit filters and unwraps it before forwarding", async () => {
  const { request, actor, registry } = await setup();
  request
    .mockResolvedValueOnce(Response.json({ entries: [], nextCursor: "next" }))
    .mockResolvedValueOnce(Response.json({ entries: [], nextCursor: null }));
  const filter = { action: "workspace.update", limit: 1 };
  const page = await registry.call("audit.list", filter, actor);
  const cursor = (page.structuredContent as { nextCursor: string }).nextCursor;
  expect(cursor).not.toBe("next");
  expect((await registry.call("audit.list", { cursor }, actor)).structuredContent).toMatchObject({
    code: "validation",
  });
  await registry.call("audit.list", { ...filter, cursor }, actor);
  expect(request).toHaveBeenCalledTimes(2);
  expect(JSON.parse(request.mock.calls[1]?.[1]?.body as string)).toEqual({
    ...filter,
    cursor: "next",
  });
});
