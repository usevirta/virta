import { Inject, Injectable } from "@nestjs/common";
import {
  createSession,
  resolveSession,
  revokeSession,
  type SessionLifetime,
} from "@virta/schema/session";
import { AccessEventsService } from "../access/access-events.service";
import { CONFIG, type Config } from "../config/config";
import { REDIS } from "../redis/redis.module";
import { readCookie, sessionCookieName, sessionCookieOptions } from "./cookies";
import type { Request, Response } from "express";
import type { Redis } from "ioredis";

/**
 * Server-side sessions in Redis, through the session store shared with the collab server.
 * The client only holds an opaque random id; Redis stores its hash.
 * Lifetime is sliding: each successful lookup extends it by SESSION_TTL_SECONDS, but a session
 * never outlives SESSION_ABSOLUTE_TTL seconds from its creation.
 */
@Injectable()
export class SessionService {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(AccessEventsService) private readonly accessEvents: AccessEventsService,
  ) {}

  get ttlSeconds(): number {
    return this.config.SESSION_TTL_SECONDS;
  }

  private get lifetime(): SessionLifetime {
    return {
      ttlSeconds: this.config.SESSION_TTL_SECONDS,
      absoluteTtlSeconds: this.config.SESSION_ABSOLUTE_TTL,
    };
  }

  create(userId: string): Promise<string> {
    return createSession(this.redis, userId, this.lifetime);
  }

  /**
   * Signs `userId` in on the response with a fresh session id. Any session the request already
   * carried is destroyed first, so a session id fixed before login never becomes authenticated.
   */
  async signIn(req: Request, res: Response, userId: string): Promise<void> {
    const secure = this.config.SESSION_COOKIE_SECURE;
    const name = sessionCookieName(secure);
    const previous = readCookie(req.headers.cookie, name);
    if (previous) await this.destroy(previous);
    const sessionId = await this.create(userId);
    res.cookie(name, sessionId, sessionCookieOptions(secure, this.ttlSeconds));
  }

  /** Returns the session's user id and extends its lifetime, or null for an unknown session. */
  resolve(sessionId: string): Promise<string | null> {
    return resolveSession(this.redis, sessionId, this.lifetime);
  }

  /** Destroys a session and closes the collab connections opened with it (logout, rotation). */
  async destroy(sessionId: string): Promise<void> {
    const userId = await revokeSession(this.redis, sessionId);
    if (userId !== null) await this.accessEvents.changed({ userId });
  }
}
