import { Inject, Injectable } from "@nestjs/common";
import { isLocale, type Locale } from "@virta/schema";
import { NotFoundError, UnauthenticatedError } from "@virta/schema/errors";
import { z } from "zod";
import { apiUrl, CONFIG, type Config } from "../config/config";
import { I18nService } from "../i18n/i18n.service";
import { MailerService } from "../mail/mailer.service";
import { renderMagicLinkMail } from "../mail/templates/magic-link";
import { REDIS } from "../redis/redis.module";
import { UsersService, type UserProfile } from "../users/users.service";
import { RateLimiter } from "./rate-limiter";
import { generateToken, hashToken } from "./tokens";
import type { Redis } from "ioredis";

/**
 * A web app path to open after signing in. Always built by the server (never taken from a
 * request), and checked again on the way out: a same-origin absolute path only.
 */
const LandingPath = z
  .string()
  .max(512)
  .regex(/^\/(?![/\\])[^\s\\]*$/);

const PendingLink = z.object({
  email: z.string(),
  locale: z.string().nullable(),
  landing: LandingPath.optional(),
  inviteId: z.uuid().optional(),
});

const linkKey = (token: string) => `magic-link:${hashToken(token)}`;

/** Lowercased and trimmed, so rate limits and accounts do not split on letter case. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export type MagicLinkRequest = { email: string; locale?: Locale | undefined; ip: string };

@Injectable()
export class MagicLinkService {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(RateLimiter) private readonly rateLimiter: RateLimiter,
    @Inject(UsersService) private readonly users: UsersService,
    @Inject(I18nService) private readonly i18n: I18nService,
    @Inject(MailerService) private readonly mailer: MailerService,
  ) {}

  /**
   * Emails a single-use sign-in link. The outcome is the same whether or not an account exists
   * (accounts are created on verification), so the endpoint reveals nothing about registered emails.
   */
  async request({ email: rawEmail, locale, ip }: MagicLinkRequest): Promise<void> {
    if (this.config.AUTH_MAGIC_LINK === false) throw new NotFoundError("Email login disabled");
    const email = normalizeEmail(rawEmail);
    const windowSeconds = this.config.MAGIC_LINK_RATE_WINDOW_SECONDS;
    await this.rateLimiter.hit({
      key: `magic-link:ip:${ip}`,
      limit: this.config.MAGIC_LINK_IP_LIMIT,
      windowSeconds,
    });
    await this.rateLimiter.hit({
      key: `magic-link:email:${hashToken(email)}`,
      limit: this.config.MAGIC_LINK_EMAIL_LIMIT,
      windowSeconds,
    });

    const ttlSeconds = this.config.MAGIC_LINK_TTL_SECONDS;
    const link = await this.issueLink(email, locale ?? null, ttlSeconds);

    const stored = (await this.users.findByEmail(email))?.locale;
    await this.mailer.send(
      renderMagicLinkMail(this.i18n, {
        to: email,
        locale: locale ?? stored ?? "",
        link,
        ttlSeconds,
      }),
    );
  }

  /**
   * Stores a single-use sign-in token for an email and returns its verify URL, without sending
   * anything or rate limiting. For callers that deliver the link themselves (e.g. invitations).
   * `landing` is the web app path the link opens after signing in (the home page by default).
   */
  async issueLink(
    rawEmail: string,
    locale: Locale | null,
    ttlSeconds: number,
    landing?: string,
    inviteId?: string,
  ): Promise<string> {
    if (this.config.AUTH_MAGIC_LINK === false) {
      // Invitations still reach the login screen, but cannot create an email session.
      const login = new URL("/login", this.config.WEB_URL);
      if (inviteId) login.searchParams.set("invite", inviteId);
      if (landing?.startsWith("/p/")) login.searchParams.set("project", landing.slice(3));
      return login.toString();
    }
    const token = generateToken();
    await this.redis.set(
      linkKey(token),
      JSON.stringify({
        email: normalizeEmail(rawEmail),
        locale,
        inviteId,
        ...(landing === undefined ? {} : { landing: LandingPath.parse(landing) }),
      }),
      "EX",
      ttlSeconds,
    );
    const link = apiUrl(this.config, "/auth/magic-link/verify");
    link.searchParams.set("token", token);
    return link.toString();
  }

  /**
   * Consumes a link atomically (GETDEL) and returns its user, creating the account on first use,
   * with the web app path to open next.
   */
  async verify(token: string): Promise<{ user: UserProfile; landing: string }> {
    if (this.config.AUTH_MAGIC_LINK === false) throw new NotFoundError("Email login disabled");
    const raw = await this.redis.getdel(linkKey(token));
    if (raw === null) throw new UnauthenticatedError("Invalid or expired sign-in link");
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      throw new UnauthenticatedError("Invalid or expired sign-in link");
    }
    const pending = PendingLink.safeParse(value);
    if (!pending.success) throw new UnauthenticatedError("Invalid or expired sign-in link");
    const { email, locale, landing } = pending.data;
    if (pending.data.inviteId && !(await this.users.acceptInvite(pending.data.inviteId, email)))
      throw new UnauthenticatedError("Invalid or expired sign-in link");
    const user = await this.users.findOrCreateByEmail(email, isLocale(locale) ? locale : null);
    return { user, landing: landing ?? "/" };
  }
}
