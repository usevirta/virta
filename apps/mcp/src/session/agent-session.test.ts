import { randomUUID } from "node:crypto";
import { findLiveAgentSession } from "@virta/schema/agent-sessions";
import { expect, it, vi } from "vitest";
import { AgentSessions } from "./agent-session";
import type { AgentCollabClient } from "./collab-client";
import type { McpActor } from "../tools/registry";
import type * as sessionModule from "@virta/schema/agent-sessions";
import type { Db } from "@virta/schema/db";
import type { LockRegistry } from "@virta/schema/lock-registry";

vi.mock("@virta/schema/agent-sessions", async (importOriginal) => ({
  ...(await importOriginal<typeof sessionModule>()),
  findLiveAgentSession: vi.fn(),
}));

it("blocks opens during the lease and replaces an ended cache entry even after a missed disconnect", async () => {
  const actor: McpActor = {
    userId: randomUUID(),
    workspaceId: randomUUID(),
    scopes: ["read", "write"],
    credentialId: randomUUID(),
    credentialKind: "api_token",
    clientName: "Studio",
  };
  const projectId = randomUUID();
  const close = vi.fn();
  const exists = vi.fn().mockResolvedValueOnce(1).mockResolvedValue(0);
  const rows = {
    id: randomUUID(),
    workspaceId: actor.workspaceId,
    workspaceRole: "editor",
    override: null,
    userName: "Ada",
    endedAt: null as Date | null,
  };
  const query = {
    from: () => query,
    innerJoin: () => query,
    leftJoin: () => query,
    where: () => Object.assign([rows], { for: () => [rows] }),
  };
  const db = {
    select: () => query,
    transaction: (run: (tx: unknown) => unknown) => run(db),
    insert: () => ({ values: () => ({ returning: () => [{ id: randomUUID() }] }) }),
    update: () => ({ set: () => ({ where: vi.fn() }) }),
  };
  vi.mocked(findLiveAgentSession).mockImplementation((_, id) =>
    Promise.resolve({
      id,
      projectId,
      workspaceId: actor.workspaceId,
      userId: actor.userId,
      userName: "Ada",
      clientName: actor.clientName,
      role: "editor",
      projectRole: "editor",
      scopes: ["read", "write"],
    }),
  );
  const sessions = new AgentSessions({
    db: db as unknown as Db,
    locks: {} as LockRegistry,
    redis: { exists },
    redisPrefix: "test:",
    collab: { url: "", agentToken: "" },
    connect: () => Promise.resolve({ close } as unknown as AgentCollabClient),
  });
  await expect(sessions.forProject(actor, projectId)).rejects.toMatchObject({ code: "conflict" });
  const before = await sessions.forProject(actor, projectId);
  expect(await sessions.forProject(actor, projectId)).toBe(before);
  rows.endedAt = new Date();
  const after = await sessions.forProject(actor, projectId);
  expect(before.ended).toBe(true);
  expect(close).toHaveBeenCalledTimes(1);
  expect(after.id).not.toBe(before.id);
  await expect(before.transact(before.rootDocId, () => undefined)).rejects.toMatchObject({
    code: "conflict",
  });
  await sessions.closeAll();
});
