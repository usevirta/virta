import { randomUUID } from "node:crypto";
import { restoreKeys } from "@virta/schema/db/restore-request";
import { expect, it, vi } from "vitest";
import { RestoreController } from "./restore.controller";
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
