import { randomUUID } from "node:crypto";
import { pageTarget, renderJob, renderKey, RENDER_TIMEOUT_MS } from "@virta/schema/queues";
import { expect, it, vi } from "vitest";
import { AgentRenderService } from "./agent-render.service";
import type { RateLimiter } from "./auth/rate-limiter";
import type { Redis } from "ioredis";

const add = vi.hoisted(() => vi.fn());
vi.mock("bullmq", () => ({
  Queue: class {
    add = add;
  },
}));
const request = {
  kind: "page.dom" as const,
  ...pageTarget.parse({ pageId: "page00000001", viewport: { width: 10, height: 20 } }),
};
it("bounds the entire queue wait even if enqueue never returns", async () => {
  vi.useFakeTimers();
  try {
    add.mockReturnValueOnce(new Promise(() => {}));
    const service = new AgentRenderService({} as Redis, { hit: vi.fn() } as unknown as RateLimiter);
    const result = service.render(randomUUID(), randomUUID(), request);
    const assertion = expect(result).rejects.toMatchObject({
      code: "conflict",
      message: "Render timed out",
      details: { reason: "render_timeout" },
    });
    await vi.advanceTimersByTimeAsync(RENDER_TIMEOUT_MS);
    await assertion;
  } finally {
    vi.useRealTimers();
  }
});

it("consumes only the result for this request and queues no credential", async () => {
  const getdel = vi.fn().mockResolvedValue(JSON.stringify({ nodes: [], truncated: false }));
  const hit = vi.fn();
  const service = new AgentRenderService(
    { getdel } as unknown as Redis,
    { hit } as unknown as RateLimiter,
  );
  const projectId = randomUUID(),
    userId = randomUUID();
  const result = await service.render(projectId, userId, request);
  expect(result).toEqual({ nodes: [], truncated: false });
  const job = renderJob.parse(add.mock.lastCall?.[1]);
  expect(job).toMatchObject({ projectId, request });
  expect(getdel).toHaveBeenCalledWith(renderKey(job.requestId));
  expect(hit).toHaveBeenCalledOnce();
});
