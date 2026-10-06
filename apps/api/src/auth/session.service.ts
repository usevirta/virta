import { Inject, Injectable } from "@nestjs/common";
import { z } from "zod";
import { CONFIG, type Config } from "../config/config";
import { REDIS } from "../redis/redis.module";
import { generateToken, hashToken } from "./tokens";
import type { Redis } from "ioredis";

const SessionRecord = z.object({ userId: z.uuid(), createdAt: z.string() });

const sessionKey = (sessionId: string) => `session:${hashToken(sessionId)}`;

/**
 * Server-side sessions in Redis. The client only holds an opaque random id; Redis stores its hash.
 * Lifetime is sliding: each successful lookup extends it by SESSION_TTL_SECONDS, but a session
 * never outlives SESSION_ABSOLUTE_TTL seconds from its creation.
 */
@Injectable()
export class SessionService {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  get ttlSeconds(): number {
    return this.config.SESSION_TTL_SECONDS;
  }

  async create(userId: string): Promise<string> {
    const sessionId = generateToken();
    const record = { userId, createdAt: new Date().toISOString() };
    await this.redis.set(sessionKey(sessionId), JSON.stringify(record), "EX", this.ttlSeconds);
    return sessionId;
  }

  /** Returns the session's user id and extends its lifetime, or null for an unknown session. */
  async resolve(sessionId: string): Promise<string | null> {
    const raw = await this.redis.getex(sessionKey(sessionId), "EX", this.ttlSeconds);
    if (raw === null) return null;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
    const parsed = SessionRecord.safeParse(value);
    if (!parsed.success) return null;
    const ageMs = Date.now() - Date.parse(parsed.data.createdAt);
    if (!(ageMs < this.config.SESSION_ABSOLUTE_TTL * 1000)) {
      await this.destroy(sessionId);
      return null;
    }
    return parsed.data.userId;
  }

  async destroy(sessionId: string): Promise<void> {
    await this.redis.del(sessionKey(sessionId));
  }
}
