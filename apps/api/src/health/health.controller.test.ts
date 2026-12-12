import { describe, expect, it, vi } from "vitest";
import { HealthController } from "./health.controller";
import type { Db } from "@virta/schema/db";
import type { Response } from "express";
import type { Redis } from "ioredis";

function setup(opts: { db?: boolean; redis?: boolean }) {
  const db = {
    execute:
      opts.db === false
        ? vi.fn().mockRejectedValue(new Error("down"))
        : vi.fn().mockResolvedValue([]),
  } as unknown as Db;
  const redis = {
    ping:
      opts.redis === false
        ? vi.fn().mockRejectedValue(new Error("down"))
        : vi.fn().mockResolvedValue("PONG"),
  } as unknown as Redis;
  const status = vi.fn();
  const res = { status } as unknown as Response;
  return { controller: new HealthController(db, redis), res, status };
}

describe("HealthController", () => {
  it("returns server time in milliseconds independently of dependency health", () => {
    const { controller } = setup({ db: false, redis: false });
    const before = Date.now();
    const { now } = controller.time();
    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThanOrEqual(Date.now());
  });

  it("reports ok with 200 when both dependencies are up", async () => {
    const { controller, res, status } = setup({});
    expect(await controller.check(res)).toEqual({ status: "ok", db: "up", redis: "up" });
    expect(status).not.toHaveBeenCalled();
  });

  it("returns 503 when the database is down", async () => {
    const { controller, res, status } = setup({ db: false });
    expect(await controller.check(res)).toEqual({ status: "down", db: "down", redis: "up" });
    expect(status).toHaveBeenCalledWith(503);
  });

  it("returns 503 when redis is down", async () => {
    const { controller, res, status } = setup({ redis: false });
    expect(await controller.check(res)).toEqual({ status: "down", db: "up", redis: "down" });
    expect(status).toHaveBeenCalledWith(503);
  });

  it("treats a hanging dependency as down", async () => {
    vi.useFakeTimers();
    try {
      const { controller, res } = setup({});
      (controller as unknown as { redis: { ping: () => Promise<never> } }).redis.ping = () =>
        new Promise<never>(() => undefined);
      const pending = controller.check(res);
      await vi.advanceTimersByTimeAsync(2500);
      expect(await pending).toMatchObject({ status: "down", redis: "down" });
    } finally {
      vi.useRealTimers();
    }
  });
});
