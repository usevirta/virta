import { randomUUID } from "node:crypto";
import { newId } from "@virta/schema";
import { expect, it, vi } from "vitest";
import { createWireframeProposal } from "../../lib/wireframe-proposal";
import { ToolRegistry, type McpActor } from "../registry";
import { registerWireframeWrites } from "./wireframe";
import type { AgentSessions } from "../../session/agent-session";
import type { CallRateLimiter } from "../../session/rate-limit";
import type { Db } from "@virta/schema/db";

vi.mock("../../lib/wireframe-proposal", () => ({ createWireframeProposal: vi.fn() }));

it("requires every grant before opening a session and audits detached conflicts as writes", async () => {
  const actor: McpActor = {
    userId: randomUUID(),
    workspaceId: randomUUID(),
    credentialKind: "api_token",
    credentialId: randomUUID(),
    scopes: ["read", "wireframe", "write", "lock"],
    clientName: "Studio",
  };
  const agent = { id: randomUUID(), audit: vi.fn() };
  const sessions = { forProject: vi.fn().mockResolvedValue(agent) };
  const limiter = { credential: vi.fn(), session: vi.fn() };
  const registry = new ToolRegistry({
    sessions: sessions as unknown as AgentSessions,
    limiter: limiter as unknown as CallRateLimiter,
  });
  const db = {} as Db;
  registerWireframeWrites(registry, { db });
  const name = "wireframe.generate";
  const request = {
    sectionId: newId<"NodeId">(),
    mode: "replace",
    proposalId: "A",
    pages: [{ screenKey: "main", html: "<p>Hello</p>", css: "" }],
  };
  const input = { projectId: randomUUID(), ...request };
  for (const grant of ["wireframe", "write", "lock"]) {
    const result = await registry.call(name, input, {
      ...actor,
      scopes: actor.scopes.filter((s) => s !== grant),
    });
    expect(result.structuredContent).toMatchObject({ code: "forbidden" });
  }
  expect(
    (await registry.call(name, { ...input, extra: true }, actor)).structuredContent,
  ).toMatchObject({ code: "validation" });
  expect(sessions.forProject).not.toHaveBeenCalled();
  vi.mocked(createWireframeProposal).mockResolvedValue({
    status: "confirmation-required",
    proposalId: "A",
  });
  const result = await registry.call(name, input, actor);
  expect(result.structuredContent).toMatchObject({
    code: "conflict",
    message: expect.stringContaining("side-by-side") as string,
  });
  expect(createWireframeProposal).toHaveBeenCalledWith(db, agent, request);
  expect(limiter.credential).toHaveBeenCalledWith(actor.credentialId, "write");
  expect(limiter.session).toHaveBeenCalledWith(agent.id, actor.credentialId, "write");
  expect(agent.audit).toHaveBeenCalledWith("agent.action", name, { ok: false });
});
