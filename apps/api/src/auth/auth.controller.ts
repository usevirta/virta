import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import { SUPPORTED_LOCALES } from "@virta/schema";
import { UnauthenticatedError } from "@virta/schema/errors";
import { z } from "zod";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { CONFIG, type Config } from "../config/config";
import { UsersService, type UserProfile } from "../users/users.service";
import { AuthGuard } from "./auth.guard";
import { readCookie, sessionCookieName, sessionCookieOptions } from "./cookies";
import { CurrentUser } from "./current-user";
import { MagicLinkService } from "./magic-link.service";
import { SessionService } from "./session.service";
import type { Request, Response } from "express";

export const MagicLinkBody = z
  .object({ email: z.email().max(254), locale: z.enum(SUPPORTED_LOCALES).optional() })
  .strict();

export const VerifyQuery = z.object({ token: z.string().min(1).max(256) });

@Controller("auth")
export class AuthController {
  constructor(
    @Inject(MagicLinkService) private readonly magicLinks: MagicLinkService,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(UsersService) private readonly users: UsersService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** Always 202 for a well-formed request, whether or not the email has an account. */
  @Post("magic-link")
  @HttpCode(HttpStatus.ACCEPTED)
  async requestMagicLink(
    @Body(new ZodValidationPipe(MagicLinkBody)) body: z.infer<typeof MagicLinkBody>,
    @Req() req: Request,
  ): Promise<void> {
    await this.magicLinks.request({ email: body.email, locale: body.locale, ip: req.ip ?? "" });
  }

  /**
   * Consumes the link, rotates the session (any session already on the cookie is destroyed) and
   * redirects to the web app. The redirect target is fixed to WEB_URL, never taken from input.
   */
  @Get("magic-link/verify")
  async verifyMagicLink(
    @Query(new ZodValidationPipe(VerifyQuery)) query: z.infer<typeof VerifyQuery>,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    res.setHeader("cache-control", "no-store");
    res.setHeader("referrer-policy", "no-referrer");
    const user = await this.magicLinks.verify(query.token);
    const secure = this.config.SESSION_COOKIE_SECURE;
    const name = sessionCookieName(secure);
    const previous = readCookie(req.headers.cookie, name);
    if (previous) await this.sessions.destroy(previous);
    const sessionId = await this.sessions.create(user.id);
    res.cookie(name, sessionId, sessionCookieOptions(secure, this.sessions.ttlSeconds));
    res.redirect(HttpStatus.SEE_OTHER, new URL("/", this.config.WEB_URL).toString());
  }

  @Get("me")
  @UseGuards(AuthGuard)
  async me(@CurrentUser() userId: string): Promise<UserProfile> {
    const user = await this.users.findById(userId);
    if (!user) throw new UnauthenticatedError();
    return user;
  }

  /** Destroys the server-side session and clears the cookie; idempotent. */
  @Post("logout")
  @HttpCode(HttpStatus.NO_CONTENT)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<void> {
    const secure = this.config.SESSION_COOKIE_SECURE;
    const name = sessionCookieName(secure);
    const sessionId = readCookie(req.headers.cookie, name);
    if (sessionId) await this.sessions.destroy(sessionId);
    res.clearCookie(name, sessionCookieOptions(secure));
  }
}
