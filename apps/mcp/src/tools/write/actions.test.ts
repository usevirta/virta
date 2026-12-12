import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { ToolRegistry, type McpActor } from "../registry";
import { registerCommentWrites } from "./comment";
import { registerVersionWrites } from "./version";
import type { AgentSessions } from "../../session/agent-session";

const actor: McpActor = {
  userId: randomUUID(),
  workspaceId: randomUUID(),
  scopes: ["read", "comment", "write"],
  credentialId: randomUUID(),
  credentialKind: "api_token",
  clientName: "Studio",
};
const projectId = randomUUID(),
  threadId = randomUUID();
function setup() {
  const audit = vi.fn();
  const sessions = {
    forProject: vi.fn().mockResolvedValue({ id: "session", sessionSecret: "proof", audit }),
  };
  const registry = new ToolRegistry({ sessions: sessions as unknown as AgentSessions });
  const request = vi.fn<typeof fetch>();
  const api = { apiUrl: "https://api.test/", request };
  registerCommentWrites(registry, api);
  registerVersionWrites(registry, api);
  return { registry, request, audit };
}

it("checks comment scope independently of write and rejects forged authors", async () => {
  const { registry, request } = setup();
  const result = await registry.call(
    "comment.resolve",
    { projectId, threadId },
    { ...actor, scopes: ["read", "write"] },
  );
  expect(result.structuredContent).toMatchObject({ code: "forbidden" });
  const reply = { projectId, threadId, body: { nodes: [{ type: "text", text: "hello" }] } };
  for (const args of [
    { ...reply, authorId: actor.userId },
    { ...reply, body: { nodes: [] } },
  ]) {
    expect((await registry.call("comment.reply", args, actor)).structuredContent).toMatchObject({
      code: "validation",
    });
  }
  expect(request).not.toHaveBeenCalled();
});

it("preserves denied resolves and audits the failed action", async () => {
  const { registry, request, audit } = setup();
  request.mockResolvedValue(
    Response.json({ error: { code: "forbidden", message: "Denied" } }, { status: 403 }),
  );
  const result = await registry.call("comment.resolve", { projectId, threadId }, actor);
  expect(result.structuredContent).toEqual({ code: "forbidden", message: "Denied" });
  expect(audit).toHaveBeenCalledWith("agent.action", "comment.resolve", { ok: false });
});

it("validates named versions and sends only the trimmed version input with a session proof", async () => {
  const { registry, request } = setup();
  const id = randomUUID();
  request.mockResolvedValue(Response.json({ id }));
  for (const name of [" ", "x".repeat(161)])
    expect(
      (await registry.call("version.create", { projectId, name }, actor)).structuredContent,
    ).toMatchObject({ code: "validation" });
  const result = await registry.call(
    "version.create",
    { projectId, name: " Draft ", description: " Review " },
    actor,
  );
  expect(result.structuredContent).toEqual({ versionId: id });
  expect(request).toHaveBeenCalledExactlyOnceWith(
    "https://api.test/agent-actions/session/version.create",
    expect.objectContaining({
      redirect: "error",
      headers: { authorization: "Bearer proof", "content-type": "application/json" },
      body: JSON.stringify({ name: "Draft", description: "Review" }),
    }),
  );
});
