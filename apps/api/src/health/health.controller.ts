import { Controller, Get, Header, HttpStatus, Inject, Res } from "@nestjs/common";
import { sql } from "drizzle-orm";
import { Public } from "../auth/public.decorator";
import { DB } from "../db/db.module";
import { REDIS } from "../redis/redis.module";
import type { Db } from "@virta/schema/db";
import type { Response } from "express";
import type { Redis } from "ioredis";

export type DependencyStatus = "up" | "down";
export type HealthReport = { status: "ok" | "down"; db: DependencyStatus; redis: DependencyStatus };

const PROBE_TIMEOUT_MS = 2000;

async function probe(check: () => Promise<unknown>): Promise<DependencyStatus> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      check(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("probe timeout")), PROBE_TIMEOUT_MS);
      }),
    ]);
    return "up";
  } catch {
    return "down";
  } finally {
    clearTimeout(timer);
  }
}

@Public()
@Controller("health")
export class HealthController {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  @Get("time")
  @Header("Cache-Control", "no-store")
  time() {
    return { now: Date.now() };
  }

  @Get()
  async check(@Res({ passthrough: true }) res: Response): Promise<HealthReport> {
    const [db, redis] = await Promise.all([
      probe(() => this.db.execute(sql`select 1`)),
      probe(() => this.redis.ping()),
    ]);
    const ok = db === "up" && redis === "up";
    if (!ok) res.status(HttpStatus.SERVICE_UNAVAILABLE);
    return { status: ok ? "ok" : "down", db, redis };
  }
}
