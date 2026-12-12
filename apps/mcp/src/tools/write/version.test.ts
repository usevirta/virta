import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { createBearerAuthenticate } from "../../auth";
import { ToolRegistry } from "../registry";
import { registerVersionWrites } from "./version";
import type { McpCredential } from "@virta/schema/oauth";
import type { IncomingMessage } from "node:http";

const credential: McpCredential = {
  userId: randomUUID(),
  workspaceId: randomUUID(),
  role: "admin",
  kind: "api_token",
  scopes: ["read", "write", "lock", "members"],
  credentialId: randomUUID(),
  clientName: "Studio",
};
async function setup() {
  const request = vi.fn<typeof fetch>();
  const registry = new ToolRegistry();
  registerVersionWrites(registry, { apiUrl: "https://api.example/", request });
  const auth = createBearerAuthenticate({
    resource: "https://example/mcp",
    clientKey: () => "test",
    verifier: { verify: () => Promise.resolve(credential) },
  });
  const actor = await auth({ headers: { authorization: "Bearer test-only" } } as IncomingMessage);
  return { request, actor, registry };
}
const projectId = randomUUID(),
  versionId = randomUUID(),
  requestId = randomUUID(),
  safetyVersionId = randomUUID();
const target = { projectId, versionId, requestId, confirm: true };

it("polls using only the credential until the safety version is available", async () => {
  const { request, actor, registry } = await setup();
  request
    .mockResolvedValueOnce(Response.json({ requestId }))
    .mockResolvedValueOnce(Response.json({ requestId, status: "pending" }))
    .mockResolvedValueOnce(Response.json({ requestId, status: "ok", safetyVersionId }));
  expect((await registry.call("version.restore", target, actor)).structuredContent).toEqual({
    requestId,
    status: "ok",
    safetyVersionId,
  });
  expect(request).toHaveBeenCalledTimes(3);
  for (const [url, init] of request.mock.calls.slice(1)) {
    expect(url).toBe("https://api.example/agent-api/version.restoreStatus");
    expect(init?.headers).toMatchObject({ authorization: "Bearer test-only" });
    expect(JSON.parse(init?.body as string)).toEqual({ projectId, requestId });
  }
});

it("supports asynchronous restores and reports failed jobs without retrying writes", async () => {
  const { request, actor, registry } = await setup();
  request
    .mockResolvedValueOnce(Response.json({ requestId }))
    .mockResolvedValueOnce(Response.json({ requestId }))
    .mockResolvedValueOnce(Response.json({ requestId, status: "failed", error: "Restore failed" }));
  expect(
    (await registry.call("version.restore", { ...target, wait: false }, actor)).structuredContent,
  ).toEqual({ requestId, status: "pending" });
  expect((await registry.call("version.restore", target, actor)).structuredContent).toEqual({
    requestId,
    status: "failed",
    error: "Restore failed",
  });
  expect(request).toHaveBeenCalledTimes(3);
});

it("requires confirmation, valid named fields and a requester only on answers", async () => {
  const { request, actor, registry } = await setup();
  const lock = { projectId, objectId: randomUUID() };
  for (const [name, args] of [
    ["version.restore", { projectId, versionId }],
    ["version.delete", { projectId, versionId }],
    ["lock.forceRelease", lock],
    ["version.update", { projectId, versionId, name: " " }],
    ["version.update", { projectId, versionId }],
    ["version.update", { projectId, versionId, name: "n".repeat(161) }],
    ["version.update", { projectId, versionId, description: "d".repeat(4001) }],
    ["version.restore", { projectId, versionId, confirm: true }],
    ["version.restore", { projectId, versionId, requestId }],
    ["lock.request", { ...lock, action: "accept" }],
    ["lock.request", { ...lock, action: "cancel", requesterId: randomUUID() }],
  ] as const)
    expect((await registry.call(name, args, actor)).structuredContent).toMatchObject({
      code: "validation",
    });
  expect(request).not.toHaveBeenCalled();
});

it("keeps the restore ID across lost submission and polling responses", async () => {
  const { request, actor, registry } = await setup();
  request
    .mockRejectedValueOnce(new Error("lost"))
    .mockResolvedValueOnce(Response.json({ requestId }))
    .mockRejectedValueOnce(new Error("lost"));
  for (let i = 0; i < 2; i++) {
    const result = await registry.call("version.restore", target, actor);
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({ requestId });
    expect(JSON.parse(request.mock.calls[i]![1]?.body as string)).toEqual(target);
  }
  expect(request).toHaveBeenCalledTimes(3);
});
it("edits or clears only the description without sending a name", async () => {
  const { request, actor, registry } = await setup();
  for (const description of ["only", null]) {
    const input = { projectId, versionId, description };
    const version = {
      id: versionId,
      kind: "named",
      name: "Original",
      description,
      createdAt: new Date().toISOString(),
    };
    request.mockResolvedValueOnce(Response.json(version));
    expect((await registry.call("version.update", input, actor)).structuredContent).toEqual(
      version,
    );
    expect(JSON.parse(request.mock.calls.at(-1)![1]?.body as string)).toEqual(input);
  }
});
