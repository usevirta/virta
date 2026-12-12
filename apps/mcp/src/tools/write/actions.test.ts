import { randomUUID } from "node:crypto";
import { effectiveScopes } from "@virta/schema";
import { expect, it, vi } from "vitest";
import { ToolRegistry, type McpActor } from "../registry";
import { registerCommentWrites } from "./comment";
import { registerExport } from "./export";
import { registerGit } from "./git";
import { registerVersionWrites } from "./version";
import type { AgentSessions } from "../../session/agent-session";

const actor: McpActor = {
  userId: randomUUID(),
  workspaceId: randomUUID(),
  scopes: ["read", "comment", "write", "export", "git"],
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
  registerExport(registry, api);
  registerGit(registry, api);
  registerVersionWrites(registry, api);
  return { registry, request, audit, sessions };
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

it("marks deletion destructive and checks voting scopes before dispatch", async () => {
  const { registry, request } = setup();
  expect(
    registry.list().find((tool) => tool.name === "comment.update")?.annotations?.destructiveHint,
  ).toBe(true);
  const args = { projectId, boardId: "board0000001", sectionId: "section00001" };
  const viewer: McpActor = { ...actor, scopes: ["read", "comment"] };
  for (const action of ["start", "end"])
    expect(
      (await registry.call("workshop.vote", { ...args, action }, viewer)).structuredContent,
    ).toMatchObject({ code: "forbidden" });
  const vote = { ...args, action: "vote", nodeId: "sticky000001" };
  expect((await registry.call("workshop.vote", vote, viewer)).structuredContent).toMatchObject({
    code: "forbidden",
  });
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValue(Response.json({ active: true, total: 1, totals: {}, votesPerUser: 5 }));
  expect(
    (await registry.call("workshop.vote", vote, { ...actor, scopes: ["read", "write"] }))
      .structuredContent,
  ).toMatchObject({
    total: 1,
  });
});

it("denies guest-view comments and advertises write for every voting action", async () => {
  const { registry, request } = setup();
  const guest = { ...actor, scopes: effectiveScopes(actor.scopes, "guest-view") };
  expect(
    (await registry.call("comment.reopen", { projectId, threadId }, guest)).structuredContent,
  ).toMatchObject({ code: "forbidden" });
  const missing = (action: string) =>
    registry.missingScope(
      { method: "tools/call", params: { name: "workshop.vote", arguments: { action } } },
      guest.scopes,
    );
  expect(missing("vote")).toBe("write");
  expect(missing("end")).toBe("write");
  expect(request).not.toHaveBeenCalled();
});

it.each([
  ["export.run", "export", "git"],
  ["git.push", "git", "export"],
] as const)(
  "resumes %s only with its dedicated scope and rejects overrides",
  async (name, scope, other) => {
    const { registry, request, sessions } = setup();
    const scoped: McpActor = { ...actor, scopes: ["read", scope] };
    const jobId = randomUUID(),
      url = "https://example.test/result";
    const denied = await registry.call(
      name,
      { projectId, jobId },
      { ...actor, scopes: ["read", "write", other] },
    );
    expect(denied.structuredContent).toMatchObject({ code: "forbidden" });
    expect(sessions.forProject).not.toHaveBeenCalled();
    for (const args of [
      { projectId },
      { projectId, jobId, message: "Retry" },
      { projectId, jobId, actorId: actor.userId },
    ]) {
      expect((await registry.call(name, args, scoped)).structuredContent).toMatchObject({
        code: "validation",
      });
    }
    request.mockResolvedValueOnce(Response.json({ status: "succeeded", url }));
    expect((await registry.call(name, { projectId, jobId }, scoped)).structuredContent).toEqual({
      status: "succeeded",
      jobId,
      ...(name === "git.push" ? { commitUrl: url } : { downloadUrl: url }),
    });
    expect(sessions.forProject).toHaveBeenCalledExactlyOnceWith(scoped, projectId, null, [scope]);
    expect(request).toHaveBeenCalledExactlyOnceWith(
      `https://api.test/agent-actions/session/${scope}.status`,
      expect.objectContaining({
        body: JSON.stringify({ jobId }),
      }),
    );
  },
);
it("propagates external commits without automatically opening a PR", async () => {
  const { registry, request } = setup();
  const jobId = randomUUID();
  request.mockResolvedValueOnce(Response.json({ id: jobId })).mockResolvedValueOnce(
    Response.json(
      {
        error: {
          code: "conflict",
          message: "External commits",
          details: { reason: "external_changes", proposePullRequest: true },
        },
      },
      { status: 409 },
    ),
  );
  const result = await registry.call("git.push", { projectId, message: "Release" }, actor);
  expect(result.structuredContent).toMatchObject({
    code: "conflict",
    jobId,
    reason: "external_changes",
    proposePullRequest: true,
  });
  expect(request).toHaveBeenCalledTimes(2);
});

it("returns the created job ID after a polling transport failure and resumes it", async () => {
  const { registry, request } = setup();
  const jobId = randomUUID();
  request
    .mockResolvedValueOnce(Response.json({ id: jobId }))
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(Response.json({ status: "succeeded", url: "https://example.test/zip" }));
  const failure = await registry.call("export.run", { projectId, profile: "vite" }, actor);
  expect(failure).toMatchObject({ isError: true, structuredContent: { code: "conflict", jobId } });
  const resumed = await registry.call("export.run", { projectId, jobId }, actor);
  expect(resumed.structuredContent).toMatchObject({ status: "succeeded", jobId });
  expect(
    request.mock.calls.map(([url]) => (typeof url === "string" ? url.split("/").pop() : url)),
  ).toEqual(["export.run", "export.status", "export.status"]);
});
