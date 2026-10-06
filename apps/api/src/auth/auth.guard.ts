import { Inject, Injectable, type CanActivate, type ExecutionContext } from "@nestjs/common";
import { UnauthenticatedError } from "@virta/schema/errors";
import { CONFIG, type Config } from "../config/config";
import { readCookie, sessionCookieName, sessionCookieOptions } from "./cookies";
import { SessionService } from "./session.service";
import type { AuthenticatedRequest } from "./current-user";
import type { Request, Response } from "express";

/**
 * Resolves the session cookie to `request.userId`; the only code allowed to set it.
 * Refreshes the cookie expiry so it slides together with the server-side session.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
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
