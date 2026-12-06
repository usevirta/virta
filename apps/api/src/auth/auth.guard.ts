import { Inject, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { UnauthenticatedError } from "@virta/schema/errors";
import { CONFIG, type Config } from "../config/config";
import { readCookie, sessionCookieName, sessionCookieOptions } from "./cookies";
import { IS_PUBLIC } from "./public.decorator";
import { SessionService } from "./session.service";
import type { AuthenticatedRequest } from "./current-user";
import type { Request, Response } from "express";

/**
 * Resolves the session cookie to `request.userId`; the only code allowed to set it.
 * Refreshes the cookie expiry so it slides together with the server-side session.
 * Registered globally (`APP_GUARD` in `AuthModule`): routes marked `@Public()` skip it.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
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
