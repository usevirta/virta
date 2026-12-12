import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { SyncController, SyncRequest } from "./sync.controller";
import type { RateLimiter } from "../auth/rate-limiter";
import type { ExportService } from "../exports/export.service";
import type { Db } from "@virta/schema/db";

it("requires a message or version and rejects overrides of the actor and destination", () => {
  for (const data of [
    {},
    { message: " " },
    { message: "Release", actorId: randomUUID() },
    { message: "Release", repo: "elsewhere" },
  ])
    expect(SyncRequest.safeParse(data).success).toBe(false);
});
it("pins the connection profile, launching user and named version", async () => {
  const id = randomUUID(),
    user = randomUUID(),
    versionId = randomUUID();
  const connection = {
    id: randomUUID(),
    installationRef: "12",
    exportProfile: "vite",
    repo: "org/site",
    branch: "main",
    pathPrefix: "dist",
  };
  const where = vi
    .fn()
    .mockResolvedValueOnce([connection])
    .mockResolvedValueOnce([{ name: "Release" }]);
  const db = { select: () => ({ from: () => ({ where }) }) };
  const service = { access: vi.fn().mockResolvedValue({ role: "editor" }), enqueue: vi.fn() };
  const controller = new SyncController(
    db as unknown as Db,
    service as unknown as ExportService,
    {} as RateLimiter,
  );
  await controller.create(id, user, SyncRequest.parse({ versionId }));
  expect(service.enqueue).toHaveBeenCalledWith(
    id,
    user,
    {
      target: "git",
      profile: "vite",
      options: { assetMode: "local" },
      versionId,
      gitSync: {
        connectionId: connection.id,
        actorId: user,
        repo: "org/site",
        branch: "main",
        pathPrefix: "dist",
        message: "Release",
        pullRequest: false,
      },
    },
    "user",
  );
});
it.each(["viewer", "guest-edit"])("denies Git writes to %s", async (role) => {
  const service = { access: vi.fn().mockResolvedValue({ role }) };
  const controller = new SyncController(
    {} as Db,
    service as unknown as ExportService,
    {} as RateLimiter,
  );
  await expect(
    controller.create(randomUUID(), randomUUID(), SyncRequest.parse({ message: "Release" })),
  ).rejects.toMatchObject({ code: "forbidden" });
});

it("refuses a stale destination before starting an export", async () => {
  const expected = {
    repo: "org/site",
    branch: "main",
    pathPrefix: "dist",
    exportProfile: "static",
  };
  const db = {
    select: () => ({
      from: () => ({ where: () => [{ ...expected, branch: "release", installationRef: "12" }] }),
    }),
  };
  const service = { access: vi.fn().mockResolvedValue({ role: "admin" }), enqueue: vi.fn() };
  const controller = new SyncController(
    db as unknown as Db,
    service as unknown as ExportService,
    {} as RateLimiter,
  );
  await expect(
    controller.create(
      randomUUID(),
      randomUUID(),
      SyncRequest.parse({ message: "Release", expected }),
    ),
  ).rejects.toMatchObject({ code: "conflict" });
  expect(service.enqueue).not.toHaveBeenCalled();
});

it("requires explicit consent before opening a PR replacing the repository root", async () => {
  const row = {
    id: randomUUID(),
    repo: "org/site",
    branch: "main",
    installationRef: "12",
    pathPrefix: "",
    exportProfile: "static",
  };
  const db = { select: () => ({ from: () => ({ where: () => [row] }) }) };
  const service = { access: vi.fn().mockResolvedValue({ role: "editor" }), enqueue: vi.fn() };
  const controller = new SyncController(
    db as unknown as Db,
    service as unknown as ExportService,
    {} as RateLimiter,
  );
  const request = { message: "Publish", pullRequest: true };
  const project = randomUUID(),
    user = randomUUID();
  await expect(controller.create(project, user, SyncRequest.parse(request))).rejects.toMatchObject({
    code: "validation",
  });
  expect(service.enqueue).not.toHaveBeenCalled();
  await controller.create(project, user, SyncRequest.parse({ ...request, confirmRoot: true }));
  expect(service.enqueue).toHaveBeenCalledTimes(1);
});
