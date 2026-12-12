import { RateLimitedError } from "@virta/schema/errors";
import { expect, it, vi } from "vitest";
import { ExportService } from "./export.service";
import type { exportJobs } from "@virta/schema/db";

const add = vi.hoisted(() => vi.fn());
vi.mock("bullmq", () => ({
  Queue: class {
    on = vi.fn();
    add = add;
  },
}));

it.each([false, true])(
  "recovers a throttled job after restart (superseded: %s)",
  async (superseded) => {
    add.mockClear();
    const versionId = "version";
    const hit = vi
      .fn()
      .mockRejectedValueOnce(new RateLimitedError(30))
      .mockResolvedValue(undefined);
    const record = vi.fn();
    const values = vi.fn();
    const set = vi.fn((_update: { gitSync: { dispatchAfter?: number } }) => ({ where: vi.fn() }));
    const lock = vi.fn().mockResolvedValueOnce([{ id: versionId }]);
    const limit = vi.fn();
    const query = {
      from: () => query,
      innerJoin: () => query,
      where: () => query,
      orderBy: () => query,
      for: lock,
      limit,
    };
    const db = {
      select: () => query,
      insert: () => ({ values }),
      update: () => ({ set }),
      transaction: (run: (tx: unknown) => Promise<void>) => run(db),
    };
    const service = () =>
      new ExportService(
        ...([
          db,
          { resolve: () => ({ role: "editor", project: { workspaceId: "workspace" } }) },
          {},
          { hit },
          { record },
          {},
          {},
        ] as unknown as ConstructorParameters<typeof ExportService>),
      );
    const gitSync = {
      connectionId: "git",
      repo: "org/site",
      branch: "main",
      pathPrefix: "dist",
      actorId: "owner",
      message: "Release",
      automatic: true,
      pullRequest: false,
    };
    let pinned: typeof exportJobs.$inferInsert;
    values.mockImplementation((job: typeof exportJobs.$inferInsert) => {
      pinned = job;
    });
    lock.mockImplementation(() => [pinned]);
    limit.mockImplementation(() => [{ id: pinned.id }]);
    const before = Date.now();
    const { id } = await service().enqueue(
      "project",
      "owner",
      {
        target: "git",
        profile: "vite",
        versionId,
        options: { assetMode: "local" },
        gitSync,
      },
      "agent",
    );
    expect(add).not.toHaveBeenCalled();
    expect(set.mock.calls[0]?.[0].gitSync).toMatchObject(gitSync);
    expect(set.mock.calls[0]?.[0].gitSync.dispatchAfter).toBeGreaterThanOrEqual(before + 30000);
    expect(hit).toHaveBeenCalledWith({ key: "export:owner", limit: 6, windowSeconds: 60 });
    const restarted = service();
    if (superseded) {
      limit.mockResolvedValueOnce([{ id }]).mockResolvedValueOnce([{ id: "newer" }]);
      await restarted.retryAutoSyncs();
      expect(set).toHaveBeenLastCalledWith({ status: "failed", log: "queued\nsuperseded" });
      expect(hit).toHaveBeenCalledTimes(1);
      expect(add).not.toHaveBeenCalled();
      return;
    }
    await restarted.retryAutoSyncs();
    // A concurrent scan saw the same ID, but the row is no longer pending.
    lock.mockResolvedValueOnce([]);
    await restarted.retryAutoSyncs();
    expect(hit).toHaveBeenCalledTimes(2);
    expect(values).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledTimes(1);
    expect(add).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      {
        projectId: "project",
        jobId: id,
        options: { assetMode: "local" },
      },
      expect.objectContaining({ jobId: id }),
    );
  },
);
