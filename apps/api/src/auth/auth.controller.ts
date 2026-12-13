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
} from "@nestjs/common";
import { SUPPORTED_LOCALES } from "@virta/schema";
import { UnauthenticatedError } from "@virta/schema/errors";
import { z } from "zod";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { CONFIG, type Config } from "../config/config";
import { UsersService, type UserProfile } from "../users/users.service";
import { readCookie, sessionCookieName, sessionCookieOptions } from "./cookies";
import { CurrentUser } from "./current-user";
import { MagicLinkService } from "./magic-link.service";
import { Public } from "./public.decorator";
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
  @Public()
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
   * redirects to the web app. The redirect stays on WEB_URL: its path is the one the server stored
   * with the link (e.g. the project of a guest invitation), never taken from input.
   */
  @Public()
  @Get("magic-link/verify")
  async verifyMagicLink(
    @Query() query: unknown,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    res.setHeader("cache-control", "no-store");
    res.setHeader("referrer-policy", "no-referrer");

    const invalidLink = () =>
      res.redirect(
        HttpStatus.SEE_OTHER,
        new URL("/login?authError=magic_link_invalid", this.config.WEB_URL).toString(),
      );
    const parsed = VerifyQuery.safeParse(query);
    if (!parsed.success) return invalidLink();

    let verified;
    try {
      verified = await this.magicLinks.verify(parsed.data.token);
    } catch (error) {
      if (error instanceof UnauthenticatedError) return invalidLink();
      throw error;
    }
    const { user, landing } = verified;
    await this.sessions.signIn(req, res, user.id);
    res.redirect(HttpStatus.SEE_OTHER, new URL(landing, this.config.WEB_URL).toString());
  }

  @Get("me")
  async me(@CurrentUser() userId: string): Promise<UserProfile> {
    const user = await this.users.findById(userId);
    if (!user) throw new UnauthenticatedError();
    return user;
  }

  /** Destroys the server-side session and clears the cookie; idempotent, so public. */
  @Public()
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
