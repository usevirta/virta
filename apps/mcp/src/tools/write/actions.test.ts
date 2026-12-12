import { randomUUID } from "node:crypto";
import { effectiveScopes } from "@virta/schema";
import { expect, it, vi } from "vitest";
import { createBearerAuthenticate } from "../../auth";
import { ToolRegistry, type McpActor } from "../registry";
import { registerCommentWrites } from "./comment";
import { registerExport } from "./export";
import { registerGit } from "./git";
import { registerVersionWrites } from "./version";
import type { AgentSessions } from "../../session/agent-session";
import type { IncomingMessage } from "node:http";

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
    const grants = scope === "git" ? (["git", "export"] as const) : ([scope] as const);
    const scoped: McpActor = { ...actor, scopes: ["read", ...grants] };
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
    expect(sessions.forProject).toHaveBeenCalledExactlyOnceWith(scoped, projectId, null, grants);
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
  const expected = {
    repo: "org/site",
    branch: "main",
    pathPrefix: "dist",
    exportProfile: "static",
    autoSync: false,
  };
  for (const input of [{ message: "Release" }, { versionId: randomUUID() }, { jobId, expected }]) {
    expect(
      (await registry.call("git.push", { projectId, ...input }, actor)).structuredContent,
    ).toMatchObject({ code: "validation" });
  }
  expect(request).not.toHaveBeenCalled();
  const result = await registry.call(
    "git.push",
    { projectId, expected, message: "Release" },
    actor,
  );
  const body = request.mock.calls[0]?.[1]?.body;
  expect(typeof body === "string" && JSON.parse(body)).toMatchObject({ expected });
  expect(result.structuredContent).toMatchObject({
    code: "conflict",
    jobId,
    reason: "external_changes",
    proposePullRequest: true,
  });
  expect(request).toHaveBeenCalledTimes(2);
});

it("aborts a stalled status request and preserves the export job ID", async () => {
  vi.useFakeTimers();
  try {
    const { registry, request } = setup();
    const jobId = randomUUID();
    request
      .mockResolvedValueOnce(Response.json({ id: jobId }))
      .mockImplementationOnce(() => new Promise<Response>(() => {}));
    const pending = registry.call("export.run", { projectId, profile: "vite" }, actor);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(request.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
    expect(await pending).toMatchObject({
      isError: true,
      structuredContent: { code: "conflict", jobId },
    });
  } finally {
    vi.useRealTimers();
  }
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

it("polls once per export.get, refreshes the signed URL and reports failed steps", async () => {
  const { registry, request } = setup();
  const jobId = randomUUID();
  const poll = async () =>
    (await registry.call("export.get", { projectId, jobId }, actor)).structuredContent;
  request.mockResolvedValueOnce(Response.json({ status: "running", log: "queued\ncompose" }));
  expect(await poll()).toMatchObject({ progress: ["queued", "compose"] });
  for (const signature of ["one", "two"]) {
    const url = "https://store.test/archive.zip?signature=" + signature;
    request.mockResolvedValueOnce(Response.json({ status: "succeeded", log: "ready", url }));
    expect(await poll()).toMatchObject({ downloadUrl: url });
  }
  request.mockResolvedValueOnce(
    Response.json({ status: "failed", log: "compose\ncompose_failed" }),
  );
  expect(await poll()).toMatchObject({ error: "compose_failed" });
  expect(request.mock.calls.map(([url]) => url)).toEqual(
    Array(4).fill("https://api.test/agent-actions/session/export.status"),
  );
});

it("requires export on push and marks destructive and external actions", async () => {
  const { registry, request } = setup();
  const result = await registry.call(
    "git.push",
    { projectId, message: "Release" },
    { ...actor, scopes: ["git"] },
  );
  expect(result.structuredContent).toMatchObject({ code: "forbidden" });
  expect(request).not.toHaveBeenCalled();
  const flags = Object.fromEntries(registry.list().map((t) => [t.name, t.annotations]));
  expect(flags).toMatchObject({
    "git.disconnect": { destructiveHint: true },
    "git.push": { openWorldHint: true },
    "git.get": { readOnlyHint: true },
    "export.get": { readOnlyHint: true },
  });
});

it("forwards the credential and allowlists Git settings and repository fields", async () => {
  const { registry, request } = setup();
  const auth = createBearerAuthenticate({
    resource: "https://example.test/mcp",
    clientKey: () => "test",
    verifier: {
      verify: () =>
        Promise.resolve({ ...actor, role: "editor", kind: "api_token", scopes: ["git", "read"] }),
    },
  });
  const caller = await auth({ headers: { authorization: "Bearer test-only" } } as IncomingMessage);
  const connection = {
    repo: "org/site",
    branch: "main",
    pathPrefix: "dist",
    exportProfile: "static",
    autoSync: true,
  };
  const repository = { repo: "org/site", branch: "main" };
  request.mockResolvedValueOnce(
    Response.json({
      configured: true,
      grant: "hidden",
      connection: { ...connection, installationRef: "hidden" },
      repositories: [{ ...repository, token: "hidden" }],
    }),
  );
  const state = await registry.call("git.get", { projectId }, caller);
  expect(state.structuredContent).toEqual({
    configured: true,
    connection,
    repositories: [repository],
  });
  expect(request.mock.calls[0]?.[1]?.headers).toMatchObject({ authorization: "Bearer test-only" });
  request.mockResolvedValueOnce(Response.json({ ...connection, credentialsEncrypted: "hidden" }));
  expect(
    (
      await registry.call(
        "git.connect",
        { projectId, ...repository, profile: "static", path: "dist", autoSync: true },
        caller,
      )
    ).structuredContent,
  ).toEqual(connection);
  expect(
    (await registry.call("git.disconnect", { projectId }, caller)).structuredContent,
  ).toMatchObject({ code: "validation" });
  expect(request).toHaveBeenCalledTimes(2);
});
