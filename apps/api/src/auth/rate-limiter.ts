import { Inject, Injectable } from "@nestjs/common";
import { RateLimitedError } from "@virta/schema/errors";
import { REDIS } from "../redis/redis.module";
import type { Redis } from "ioredis";

// Fixed window counter: the first hit in a window sets its expiry atomically with the increment.
const HIT_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if count == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return { count, redis.call('PTTL', KEYS[1]) }
`;

export type RateLimit = { key: string; limit: number; windowSeconds: number };

@Injectable()
export class RateLimiter {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  /** Counts one attempt and throws `rate_limited` once the window's limit is exceeded. */
  async hit({ key, limit, windowSeconds }: RateLimit): Promise<void> {
    const [count, ttlMs] = (await this.redis.eval(
      HIT_SCRIPT,
      1,
      `ratelimit:${key}`,
      windowSeconds * 1000,
    )) as [number, number];
    if (count > limit) {
      throw new RateLimitedError(Math.max(1, Math.ceil((ttlMs > 0 ? ttlMs : 0) / 1000)));
    }
  }
}
