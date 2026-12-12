import { randomUUID } from "node:crypto";
import { findLiveAgentSession } from "@virta/schema/agent-sessions";
import { ConflictError } from "@virta/schema/errors";
import { expect, it, vi } from "vitest";
import { AgentSession, AgentSessions } from "./agent-session";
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
      libraryId: null,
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

it("keys draft locks by library and session and releases them on loss of access", async () => {
  vi.useFakeTimers();
  try {
    const id = randomUUID(),
      libraryId = randomUUID(),
      workspaceId = randomUUID(),
      userId = randomUUID(),
      source = randomUUID();
    const live = {
      id,
      libraryId,
      workspaceId,
      userId,
      projectId: null,
      userName: "Member",
      clientName: "Studio",
      role: "editor",
      projectRole: "editor",
      scopes: ["read", "library", "lock"],
    } as const;
    vi.mocked(findLiveAgentSession).mockResolvedValue({ ...live, scopes: [...live.scopes] });
    const query = {
      from: () => query,
      where: () => query,
      for: () => [{ id }],
    };
    const db = {
      transaction: (run: (tx: unknown) => unknown) => run(db),
      select: () => query,
      insert: () => ({ values: vi.fn() }),
      update: () => ({ set: () => ({ where: vi.fn() }) }),
    } as unknown as Db;
    const heartbeat = vi.fn().mockRejectedValue(new ConflictError("Lock expired"));
    const acquire = vi.fn().mockResolvedValue({ token: "lease" }),
      release = vi.fn().mockResolvedValue(true);
    const session = new AgentSession(
      id,
      { libraryId },
      workspaceId,
      {
        userId,
        workspaceId,
        clientName: "Studio",
        credentialKind: "api_token",
        credentialId: randomUUID(),
        scopes: live.scopes,
      },
      null,
      undefined,
      "Studio",
      randomUUID(),
      "secret",
      { close: vi.fn() } as unknown as AgentCollabClient,
      {
        db,
        locks: { acquire, release, heartbeat } as unknown as LockRegistry,
        assertAvailable: vi.fn().mockResolvedValue(undefined),
        idleMs: 60000,
        heartbeatMs: 100,
        log: vi.fn(),
        onEnded: vi.fn(),
      },
    );
    const grant = await session.lock(source);
    await expect(session.assertLock(source, grant)).rejects.toMatchObject({ code: "conflict" });
    expect(heartbeat).toHaveBeenCalledWith(libraryId, source, id, "lease");
    expect(acquire).toHaveBeenCalledWith(libraryId, source, {
      actorKind: "agent",
      actorId: id,
      actorName: "Studio",
    });
    vi.mocked(findLiveAgentSession).mockResolvedValue(null);
    await vi.advanceTimersByTimeAsync(100);
    expect(session.ended).toBe(true);
    expect(release).toHaveBeenCalledWith(libraryId, source, id, "lease");
  } finally {
    vi.useRealTimers();
  }
});
