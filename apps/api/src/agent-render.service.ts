import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Inject, Injectable, type OnApplicationShutdown } from "@nestjs/common";
import { ConflictError, NotFoundError, ValidationError } from "@virta/schema/errors";
import {
  QUEUE_NAMES,
  renderKey,
  renderResult,
  RENDER_TIMEOUT_MS,
  type RenderJob,
} from "@virta/schema/queues";
import { Queue } from "bullmq";
import { RateLimiter } from "./auth/rate-limiter";
import { REDIS } from "./redis/redis.module";
import type { Redis } from "ioredis";

const timeout = () => new ConflictError("Render timed out", { reason: "render_timeout" });

@Injectable()
export class AgentRenderService implements OnApplicationShutdown {
  private queue?: Queue<RenderJob>;
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(RateLimiter) private readonly limiter: RateLimiter,
  ) {}
  async onApplicationShutdown() {
    await this.queue?.close();
  }

  async render(projectId: string, userId: string, request: RenderJob["request"]) {
    const expiresAt = Date.now() + RENDER_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.dispatch({ projectId, request, expiresAt, requestId: randomUUID() }, userId),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(timeout()), RENDER_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  private async dispatch(job: RenderJob, userId: string) {
    await this.limiter.hit({ key: "agent-render:" + userId, limit: 12, windowSeconds: 60 });
    this.queue ??= new Queue<RenderJob>(QUEUE_NAMES.render, { connection: this.redis });
    await this.queue.add(job.request.kind, job, { removeOnComplete: true, removeOnFail: true });
    // Keep images and page text out of BullMQ's retained completion event stream.
    while (Date.now() < job.expiresAt) {
      await delay(150);
      const raw = await this.redis.getdel(renderKey(job.requestId));
      if (!raw) continue;
      const result = renderResult.parse(JSON.parse(raw));
      if (!("failure" in result)) return result;
      switch (result.failure) {
        case "not_found":
          throw new NotFoundError("Render target not found");
        case "timeout":
          throw timeout();
        case "too_large":
          throw new ValidationError([
            {
              path: [],
              code: "too_large",
              message: "Render exceeds the size limit. Try a smaller viewport or area.",
            },
          ]);
        case "snapshot":
          throw new ConflictError("Snapshot replay failed");
        case "failed":
          throw new ConflictError("Render failed");
      }
    }
    throw timeout();
  }
}
