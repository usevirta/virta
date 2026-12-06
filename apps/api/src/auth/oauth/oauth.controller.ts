import { Controller, Get, HttpStatus, Inject, Param, Query, Req, Res } from "@nestjs/common";
import { z } from "zod";
import { ZodValidationPipe } from "../../common/zod-validation.pipe";
import { CONFIG, type Config } from "../../config/config";
import { readCookie } from "../cookies";
import { Public } from "../public.decorator";
import { SessionService } from "../session.service";
import { OAUTH_PROVIDER_IDS, type OAuthProviderId } from "./oauth-provider";
import { OAuthService, type OAuthErrorCode } from "./oauth.service";
import type { CookieOptions, Request, Response } from "express";

export const ProviderParam = z.enum(OAUTH_PROVIDER_IDS);

// Providers append their own parameters (scope, authuser, iss...), so unknown keys are dropped.
export const CallbackQuery = z.object({
  code: z.string().min(1).max(2048).optional(),
  state: z.string().min(1).max(256).optional(),
  error: z.string().max(256).optional(),
});

export type SignInMethod = "email" | OAuthProviderId;

/** Holds the flow's state in the browser that started it; `__Host-` when served over HTTPS. */
export function oauthStateCookieName(secure: boolean): string {
  return secure ? "__Host-virta_oauth_state" : "virta_oauth_state";
}

function oauthStateCookieOptions(secure: boolean, maxAgeSeconds?: number): CookieOptions {
  // Lax still sends the cookie on the provider's top-level redirect back to the callback.
  return {
    httpOnly: true,
    secure,
    sameSite: "lax",
    path: "/",
    ...(maxAgeSeconds === undefined ? {} : { maxAge: maxAgeSeconds * 1000 }),
  };
}

/** The OAuth sign-in flow runs before there is a session: every route is public. */
@Public()
@Controller("auth")
export class OAuthController {
  constructor(
    @Inject(OAuthService) private readonly oauth: OAuthService,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** Sign-in methods the web app can offer: email is always on, OAuth only when configured. */
  @Get("providers")
  providers(): SignInMethod[] {
    return ["email", ...this.oauth.configured()];
  }

  @Get("oauth/:provider/start")
  async start(
    @Param("provider", new ZodValidationPipe(ProviderParam)) provider: OAuthProviderId,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    const { state, url } = await this.oauth.start(provider, req.ip ?? "");
    const secure = this.config.SESSION_COOKIE_SECURE;
    res.setHeader("cache-control", "no-store");
    res.cookie(
      oauthStateCookieName(secure),
      state,
      oauthStateCookieOptions(secure, this.oauth.stateTtlSeconds),
    );
    res.redirect(HttpStatus.SEE_OTHER, url.toString());
  }

  /**
   * Provider redirect target. Always ends in a redirect to WEB_URL: home with a fresh session on
   * success, or the login page with a fixed error code (never reflected input) on failure.
   */
  @Get("oauth/:provider/callback")
  async callback(
    @Param("provider", new ZodValidationPipe(ProviderParam)) provider: OAuthProviderId,
    @Query(new ZodValidationPipe(CallbackQuery)) query: z.infer<typeof CallbackQuery>,
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    res.setHeader("cache-control", "no-store");
    res.setHeader("referrer-policy", "no-referrer");
    const secure = this.config.SESSION_COOKIE_SECURE;
    const cookieName = oauthStateCookieName(secure);
    const cookieState = readCookie(req.headers.cookie, cookieName);
    res.clearCookie(cookieName, oauthStateCookieOptions(secure));

    const result = await this.oauth.complete(provider, { ...query, cookieState });
    if ("error" in result) {
      res.redirect(HttpStatus.SEE_OTHER, this.loginErrorUrl(result.error));
      return;
    }
    await this.sessions.signIn(req, res, result.user.id);
    res.redirect(HttpStatus.SEE_OTHER, new URL("/", this.config.WEB_URL).toString());
  }

  private loginErrorUrl(code: OAuthErrorCode): string {
    const url = new URL("/login", this.config.WEB_URL);
    url.searchParams.set("authError", code);
    return url.toString();
  }
}
