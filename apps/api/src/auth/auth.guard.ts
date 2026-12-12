import { Inject, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { resolveShare, type Db } from "@virta/schema/db";
import { ForbiddenError, UnauthenticatedError } from "@virta/schema/errors";
import { CONFIG, type Config } from "../config/config";
import { DB } from "../db/db.module";
import { REDIS } from "../redis/redis.module";
import { shareContext, SHARE_ACCESS } from "../share-links/share-context";
import { readCookie, sessionCookieName, sessionCookieOptions } from "./cookies";
import { IS_PUBLIC } from "./public.decorator";
import { RateLimiter } from "./rate-limiter";
import { SessionService } from "./session.service";
import type { AuthenticatedRequest } from "./current-user";
import type { Request, Response } from "express";
import type { Redis } from "ioredis";

/**
 * Resolves the session cookie to `request.userId`; the only code allowed to set it.
 * Refreshes the cookie expiry so it slides together with the server-side session.
 * Registered globally (`APP_GUARD` in `AuthModule`): routes marked `@Public()` skip it.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(RateLimiter) private readonly limits: RateLimiter,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(Reflector) private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean | undefined>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic === true) return true;
    const http = context.switchToHttp();
    const request = http.getRequest<Request & AuthenticatedRequest>();
    const token = request.headers["x-virta-share"];
    if (token !== undefined) {
      const ctx = shareContext.getStore();
      if (
        !ctx ||
        typeof token !== "string" ||
        !this.reflector.getAllAndOverride<boolean>(SHARE_ACCESS, [
          context.getHandler(),
          context.getClass(),
        ])
      )
        throw new ForbiddenError("Share access denied");
      const grant = await resolveShare(this.db, this.redis, token);
      if (!grant) throw new UnauthenticatedError();
      if (grant.projectId !== (request.params["projectId"] ?? request.params["id"]))
        throw new ForbiddenError("Share access denied");
      if (request.method !== "GET" && request.params["projectId"]) {
        await this.limits.hit({
          key: "share-comments:" + grant.projectId + ":" + request.ip,
          limit: 60,
          windowSeconds: 60,
        });
      }
      ctx.grant = grant;
      request.userId = grant.userId;
      return true;
    }
    const secure = this.config.SESSION_COOKIE_SECURE;
    const name = sessionCookieName(secure);
    const sessionId = readCookie(request.headers.cookie, name);
    const userId = sessionId ? await this.sessions.resolve(sessionId) : null;
    if (!sessionId || !userId) throw new UnauthenticatedError();
    request.userId = userId;
    http
      .getResponse<Response>()
      .cookie(name, sessionId, sessionCookieOptions(secure, this.sessions.ttlSeconds));
    return true;
  }
}
