import { Subject } from "rxjs";
import { expect, it, vi } from "vitest";
import { AutoSyncListener } from "./auto-sync.listener";
import type { ExportService } from "../exports/export.service";
import type { VersionsService } from "../versions/versions.service";
import type { Db } from "@virta/schema/db";

it("dispatches once from the named event, preserves attribution and drains on shutdown", async () => {
  const namedVersionCreated = new Subject();
  const event = {
    projectId: "project",
    actorId: "owner",
    actorKind: "agent",
    name: "Release",
    versionId: "cut",
  };
  const connection = {
    id: "git",
    installationRef: "12",
    repo: "org/site",
    branch: "main",
    pathPrefix: "dist",
    exportProfile: "vite",
  };
  const where = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([connection]);
  const db = { select: () => ({ from: () => ({ where }) }) };
  const enqueue = vi.fn();
  const listener = new AutoSyncListener(
    db as unknown as Db,
    { namedVersionCreated } as unknown as VersionsService,
    { enqueue } as unknown as ExportService,
  );
  listener.onModuleInit();
  namedVersionCreated.next({ ...event, versionId: "disabled" });
  namedVersionCreated.next(event);
  await listener.onModuleDestroy();
  namedVersionCreated.next(event);
  expect(where).toHaveBeenCalledTimes(2);
  expect(enqueue).toHaveBeenCalledExactlyOnceWith(
    "project",
    "owner",
    {
      target: "git",
      versionId: "cut",
      profile: "vite",
      options: { assetMode: "local" },
      gitSync: {
        connectionId: "git",
        repo: "org/site",
        branch: "main",
        pathPrefix: "dist",
        actorId: "owner",
        message: "Release",
        pullRequest: false,
        automatic: true,
      },
    },
    "agent",
  );
});

it("retries persisted jobs on a fresh listener and stops polling on shutdown", async () => {
  vi.useFakeTimers();
  try {
    const retryAutoSyncs = vi.fn().mockResolvedValue(undefined);
    const listener = new AutoSyncListener(
      {} as Db,
      { namedVersionCreated: new Subject() } as unknown as VersionsService,
      { retryAutoSyncs } as unknown as ExportService,
    );
    listener.onModuleInit();
    await vi.advanceTimersByTimeAsync(10000);
    await listener.onModuleDestroy();
    await vi.advanceTimersByTimeAsync(10000);
    expect(retryAutoSyncs).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});
