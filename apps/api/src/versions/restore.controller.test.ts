import { randomUUID } from "node:crypto";
import { ACCESS_EVENTS_CHANNEL } from "@virta/schema/access-events";
import { restoreKeys } from "@virta/schema/db/restore-request";
import { expect, it, vi } from "vitest";
import { RestoreController } from "./restore.controller";
import { RestoreService } from "./restore.service";
import type { VersionsService } from "./versions.service";
import type { RateLimiter } from "../auth/rate-limiter";
import type { DocFlushService } from "../collab/doc-flush.service";
import type { Config } from "../config/config";
import type { Db } from "@virta/schema/db";
import type { Redis } from "ioredis";

it("routes to a source holder and keeps a slow result readable on retries", async () => {
  const args = [randomUUID(), randomUUID(), randomUUID(), randomUUID()] as const;
  const [projectId, versionId, userId, requestId] = args;
  const job = { projectId, versionId, userId, requestId };
  const keys = restoreKeys("test:");
  const publish = vi.fn().mockResolvedValue(1);
  const mget = vi.fn().mockResolvedValueOnce(["pending", keys.reply(job)]);
  const hit = vi.fn();
  const controller = new RestoreController(
    new RestoreService(
      { editable: vi.fn().mockResolvedValue("workspace") } as unknown as VersionsService,
      { hit } as unknown as RateLimiter,
      {
        exists: vi.fn().mockResolvedValueOnce(0).mockResolvedValue(1),
        set: vi.fn().mockResolvedValue("OK"),
        publish,
        mget,
      } as unknown as Redis,
      { REDIS_KEY_PREFIX: "test:" } as Config,
      {
        select: () => ({
          from: () => ({
            where: () =>
              Promise.resolve([
                { id: "root", kind: "project" },
                { id: "page", kind: "page" },
              ]),
          }),
        }),
      } as unknown as Db,
      {
        holders: (id: string) => Promise.resolve(new Set(id === "root" ? [] : ["first", "second"])),
      } as unknown as DocFlushService,
    ),
  );
  expect(await controller.restore(...args)).toEqual({ requestId });
  await vi.waitFor(() =>
    expect(publish).toHaveBeenCalledExactlyOnceWith(keys.worker("first"), JSON.stringify(job)),
  );
  expect(await controller.status(...args)).toEqual({ status: "pending" });
  const result = { status: "ok", safetyId: randomUUID() };
  mget.mockResolvedValue([JSON.stringify(result), null]);
  expect(await controller.restore(...args)).toEqual({ requestId });
  expect(await controller.status(...args)).toEqual(result);
  expect(await controller.status(...args)).toEqual(result);
  expect(hit).toHaveBeenCalledTimes(1);
  expect(publish).toHaveBeenCalledTimes(1);
});

it("recovers the committed document notification and session recheck from the audit record", async () => {
  const [projectId, versionId, userId, requestId] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ] as const;
  const job = { projectId, versionId, userId, requestId };
  const keys = restoreKeys("test:");
  const docId = randomUUID();
  const meta = { projectId, requestId, safetyId: randomUUID(), changed: [docId] };
  const finalize = vi.fn().mockResolvedValueOnce(1).mockResolvedValue(0);
  const publish = vi.fn().mockResolvedValue(1);
  const tx = {
    select: () => ({
      from: () => ({
        where: () => ({
          for: () => Promise.resolve([]),
          limit: () => Promise.resolve([{ meta }]),
        }),
      }),
    }),
  };
  const service = new RestoreService(
    { editable: vi.fn().mockResolvedValue(randomUUID()) } as unknown as VersionsService,
    {} as RateLimiter,
    {
      mget: vi.fn().mockResolvedValue(["pending", null]),
      eval: finalize,
      publish,
    } as unknown as Redis,
    { REDIS_KEY_PREFIX: "test:" } as Config,
    { transaction: (run: (transaction: typeof tx) => unknown) => run(tx) } as unknown as Db,
    {} as DocFlushService,
  );
  const result = { status: "ok", safetyId: meta.safetyId };
  const status = () => service.status(projectId, versionId, userId, requestId);
  expect(await Promise.all([status(), status()])).toEqual([result, result]);
  const args = finalize.mock.calls[0]!;
  expect(args).toContain(keys.latest(docId));
  expect(args.at(-2)).toBe(keys.committed);
  expect(JSON.parse(String(args.at(-1)))).toEqual({ ...job, changed: [docId] });
  expect(publish).toHaveBeenCalledExactlyOnceWith(
    ACCESS_EVENTS_CHANNEL,
    JSON.stringify({ projectId }),
  );
});

it("resolves status by project, owner and request after the agent session has ended", async () => {
  const projectId = randomUUID(),
    userId = randomUUID(),
    requestId = randomUUID(),
    versionId = randomUUID();
  const keys = restoreKeys("test:");
  const index = keys.version(projectId, userId, requestId);
  const get = vi.fn((key: string) => Promise.resolve(key === index ? versionId : null));
  const mget = vi.fn().mockResolvedValue([JSON.stringify({ status: "failed" }), null]);
  const service = new RestoreService(
    { editable: vi.fn().mockResolvedValue("workspace") } as unknown as VersionsService,
    {} as RateLimiter,
    { get, mget } as unknown as Redis,
    { REDIS_KEY_PREFIX: "test:" } as Config,
    {} as Db,
    {} as DocFlushService,
  );
  await expect(service.agentStatus(projectId, randomUUID(), requestId)).rejects.toMatchObject({
    code: "not_found",
  });
  await expect(service.agentStatus(randomUUID(), userId, requestId)).rejects.toMatchObject({
    code: "not_found",
  });
  expect(await service.agentStatus(projectId, userId, requestId)).toEqual({ status: "failed" });
  expect(mget).toHaveBeenCalledExactlyOnceWith(
    keys.reply({ projectId, userId, requestId, versionId }),
    keys.lock(projectId),
  );
});
