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
  scopes: ["read", "members", "guests"],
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

it("requires opt-in sharing, labels external and destructive actions and rejects owner injection", async () => {
  const { registry, actor, request } = await setup();
  const hints = (name: string) => registry.list().find((tool) => tool.name === name)?.annotations;
  expect(hints("shareLink.create")?.openWorldHint).toBe(true);
  expect(hints("shareLink.revoke")?.destructiveHint).toBe(true);
  expect(
    (
      await registry.call(
        "shareLink.create",
        { projectId: randomUUID(), permission: "view" },
        actor,
      )
    ).structuredContent,
  ).toMatchObject({ code: "forbidden" });
  for (const name of ["preferences.get", "notification.list"])
    expect(
      (await registry.call(name, { userId: randomUUID() }, actor)).structuredContent,
    ).toMatchObject({ code: "validation" });
  expect(
    (await registry.call("notification.read", { id: randomUUID(), all: true }, actor))
      .structuredContent,
  ).toMatchObject({ code: "validation" });
  expect(request).not.toHaveBeenCalled();
});

it("requires the independent opt-in grant for each lifecycle and access tool", async () => {
  const { registry, actor, request } = await setup();
  const groups = {
    projects: ["project.create", "project.update", "project.archive"],
    guests: ["guest.list", "guest.invite", "guest.update", "guest.remove"],
    members: ["workspace.rename", "member.add", "member.resend", "member.setRole", "member.remove"],
    overrides: ["override.list", "override.set", "override.remove"],
  } as const;
  const grants = ["projects", "guests", "members", "overrides"] as const;
  for (const grant of grants) {
    for (const name of groups[grant]) {
      const message = { method: "tools/call", params: { name } };
      expect(
        registry.missingScope(
          message,
          grants.filter((g) => g !== grant),
        ),
      ).toBe(grant);
      expect(registry.missingScope(message, [grant])).toBeNull();
    }
  }
  for (const name of ["member.add", "member.resend", "guest.invite"])
    expect(registry.list().find((tool) => tool.name === name)?.annotations?.openWorldHint).toBe(
      true,
    );
  const userId = randomUUID();
  expect((await registry.call("member.remove", { userId }, actor)).structuredContent).toMatchObject(
    { code: "validation" },
  );
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(Response.json({ removed: true }));
  expect(
    (await registry.call("member.remove", { userId, confirm: true }, actor)).structuredContent,
  ).toEqual({ removed: true });
});

it("defaults omitted guest permissions to comment and workspace roles to editor", async () => {
  const { registry, actor, request } = await setup();
  const email = "invitee@example.com";
  const projectId = randomUUID();
  const userId = randomUUID();
  request.mockResolvedValueOnce(Response.json({ userId, permission: "comment", invited: true }));
  await registry.call("guest.invite", { projectId, email }, actor);
  expect(JSON.parse(request.mock.calls[0]?.[1]?.body as string)).toEqual({
    projectId,
    email,
    permission: "comment",
  });
  request.mockResolvedValueOnce(Response.json({ userId, role: "editor", invited: true }));
  await registry.call("member.add", { email }, actor);
  expect(JSON.parse(request.mock.calls[1]?.[1]?.body as string)).toEqual({ email, role: "editor" });
});

it("keeps the invitation id on resends and conditional member removals", async () => {
  const { registry, actor, request } = await setup();
  const invitation = { userId: randomUUID(), inviteId: randomUUID() };
  request.mockResolvedValueOnce(Response.json({ resent: true }));
  expect((await registry.call("member.resend", invitation, actor)).structuredContent).toEqual({
    resent: true,
  });
  request.mockResolvedValueOnce(Response.json({ removed: true }));
  await registry.call("member.remove", { ...invitation, confirm: true }, actor);
  expect(JSON.parse(request.mock.calls[0]?.[1]?.body as string)).toEqual(invitation);
  expect(JSON.parse(request.mock.calls[1]?.[1]?.body as string)).toEqual({
    ...invitation,
    confirm: true,
  });
});
