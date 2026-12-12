import { randomUUID } from "node:crypto";
import { ForbiddenError } from "@virta/schema/errors";
import { expect, it, vi } from "vitest";
import { LockRequestsService } from "../locks/lock-requests.service";
import { HistoryController } from "./history.controller";
import type { AuditService } from "../audit/audit.service";
import type { Config } from "../config/config";
import type { LockService } from "../locks/lock.service";
import type { NotificationsService } from "../notifications/notifications.service";
import type { ProjectsService } from "../projects/projects.service";
import type { RestoreService } from "../versions/restore.service";
import type { VersionsService } from "../versions/versions.service";
import type { Db } from "@virta/schema/db";
import type { McpCredential } from "@virta/schema/oauth";

import type { Redis } from "ioredis";

const agent: McpCredential = {
  userId: randomUUID(),
  workspaceId: randomUUID(),
  role: "admin",
  kind: "api_token",
  scopes: ["read", "write", "lock", "members"],
  credentialId: randomUUID(),
  clientName: "Studio",
};
const projectId = randomUUID(),
  objectId = randomUUID(),
  versionId = randomUUID(),
  requesterId = randomUUID();
const holder = {
  actorKind: "user",
  actorId: requesterId,
  actorName: "Peer",
  since: new Date().toISOString(),
};
const lock = { projectId, objectId };
function setup(role: string, service?: LockRequestsService) {
  const projects = {
    resolve: vi.fn().mockResolvedValue({ role, project: { workspaceId: agent.workspaceId } }),
  };
  const versions = {
    state: vi.fn().mockResolvedValue({
      root: { id: objectId, state: "private" },
      sources: { a: "private" },
      differences: [],
    }),
  };
  const locks = { forceRelease: vi.fn().mockResolvedValue(holder) };
  const requests = {
    request: vi.fn().mockResolvedValue({ holder }),
    cancel: vi.fn().mockResolvedValue(true),
    accept: vi.fn().mockResolvedValue({ holder }),
    decline: vi.fn(),
    notifyForceRelease: vi.fn(),
  };
  const record = vi.fn();
  const restore = vi.fn();
  const api = new HistoryController(
    {} as Db,
    projects as unknown as ProjectsService,
    versions as unknown as VersionsService,
    { restore } as unknown as RestoreService,
    locks as unknown as LockService,
    service ?? (requests as unknown as LockRequestsService),
    { record } as unknown as AuditService,
  );
  return { api, requests, locks, record, restore };
}
it("limits viewer access to previews in the credential workspace", async () => {
  const { api } = setup("viewer");
  expect(await api.get(agent, { projectId, versionId })).toEqual({
    projectId,
    versionId,
    rootId: objectId,
    sourceCount: 1,
    differences: [],
  });
  await expect(
    api.get({ ...agent, workspaceId: randomUUID() }, { projectId, versionId }),
  ).rejects.toBeInstanceOf(ForbiddenError);
  await expect(
    api.restore(agent, { projectId, versionId, requestId: randomUUID(), confirm: true }),
  ).rejects.toBeInstanceOf(ForbiddenError);
  await expect(api.status(agent, { projectId, requestId: randomUUID() })).rejects.toBeInstanceOf(
    ForbiddenError,
  );
  await expect(api.request(agent, { ...lock, action: "request" })).rejects.toBeInstanceOf(
    ForbiddenError,
  );
});
it("binds each handoff to the credential owner and reserves force release for admins", async () => {
  const { api, requests, record } = setup("editor");
  for (const [action, status] of [
    ["request", "requested"],
    ["cancel", "cancelled"],
    ["accept", "accepted"],
    ["decline", "declined"],
  ] as const) {
    const answer = action === "accept" || action === "decline";
    expect(
      await api.request(agent, { ...lock, action, ...(answer ? { requesterId } : {}) }),
    ).toMatchObject({ status });
    expect(record).toHaveBeenLastCalledWith({
      actorId: agent.userId,
      actorKind: "agent",
      workspaceId: agent.workspaceId,
      action: "agent.action",
      target: "lock.request",
      meta: { projectId, objectId, action, requesterId: answer ? requesterId : agent.userId },
    });
    if (answer)
      expect(requests[action]).toHaveBeenCalledWith(projectId, objectId, requesterId, agent.userId);
  }
  requests.cancel.mockResolvedValueOnce(false);
  await api.request(agent, { ...lock, action: "cancel" });
  expect(record).toHaveBeenCalledTimes(4);
  expect(requests.request).toHaveBeenCalledWith(projectId, objectId, agent.userId, {});
  expect(requests.cancel).toHaveBeenCalledWith(projectId, objectId, agent.userId);
  await expect(api.force(agent, { ...lock, confirm: true })).rejects.toBeInstanceOf(ForbiddenError);
});
it("notifies only when an admin actually released a holder", async () => {
  const { api, requests, locks } = setup("admin");
  expect(await api.force(agent, { ...lock, confirm: true })).toEqual({ released: true });
  expect(locks.forceRelease).toHaveBeenCalledWith(projectId, objectId, agent.userId, "agent");
  locks.forceRelease.mockResolvedValueOnce(null);
  expect(await api.force(agent, { ...lock, confirm: true })).toEqual({ released: false });
  expect(requests.notifyForceRelease).toHaveBeenCalledExactlyOnceWith(
    projectId,
    objectId,
    holder,
    agent.userId,
  );
});

it("refuses a credential owner answering another holder's pending request", async () => {
  const holderId = randomUUID();
  const redis = {
    get: vi
      .fn()
      .mockResolvedValue(JSON.stringify({ holderId, notificationId: null, pageName: null })),
    eval: vi
      .fn()
      .mockResolvedValue([JSON.stringify({ ...holder, actorId: holderId, token: "grant" })]),
  };
  const requests = new LockRequestsService(
    {} as Db,
    redis as unknown as Redis,
    { REDIS_KEY_PREFIX: "test:", LOCK_TTL_SECONDS: 60 } as Config,
    {
      resolve: vi
        .fn()
        .mockResolvedValue({ role: "editor", project: { workspaceId: agent.workspaceId } }),
    } as unknown as ProjectsService,
    {} as NotificationsService,
  );
  const { api } = setup("editor", requests);
  await expect(
    api.request(agent, { ...lock, action: "accept", requesterId }),
  ).rejects.toBeInstanceOf(ForbiddenError);
  expect(redis.get).toHaveBeenCalledWith(
    `test:lock-request:${projectId}:${objectId}:${requesterId}`,
  );
  expect(redis.eval).toHaveBeenCalledTimes(1);
});

it("passes the same client restore ID to the shared service on retry", async () => {
  const { api, restore } = setup("editor");
  const requestId = randomUUID();
  for (let i = 0; i < 2; i++)
    await api.restore(agent, { projectId, versionId, requestId, confirm: true });
  expect(restore.mock.calls).toEqual(
    Array(2).fill([projectId, versionId, agent.userId, requestId, "agent"]),
  );
});
