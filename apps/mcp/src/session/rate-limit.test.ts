import { expect, it, vi } from "vitest";
import { CallRateLimiter, callKindOf } from "./rate-limit";
import type { Redis } from "ioredis";

it("charges admin tools against tighter budgets and keeps destructive edits on the write budget", async () => {
  expect(callKindOf(["read"])).toBe("read");
  expect(callKindOf(["write", "lock"])).toBe("write");
  expect(callKindOf(["read", "members"])).toBe("sensitive");
  expect(callKindOf(["write"])).toBe("write");
  const counts = new Map<string, number>();
  const redis = {
    eval: vi.fn((_script: string, _keys: number, key: string) => {
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return Promise.resolve([count, 2500]);
    }),
  };
  const log = vi.fn();
  const limiter = new CallRateLimiter(redis as unknown as Pick<Redis, "eval">, log);
  for (let i = 0; i < 15; i++) await limiter.credential("c", "sensitive");
  await expect(limiter.credential("c", "sensitive")).rejects.toMatchObject({
    retryAfterSeconds: 3,
  });
  for (let i = 0; i < 8; i++) await limiter.session("p", "c", "sensitive");
  await expect(limiter.session("p", "c", "sensitive")).rejects.toMatchObject({
    retryAfterSeconds: 3,
  });
  expect(log).toHaveBeenCalledTimes(2);
});
