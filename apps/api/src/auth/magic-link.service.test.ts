import { randomUUID } from "node:crypto";
import { NotFoundError, UnauthenticatedError } from "@virta/schema/errors";
import { expect, it, vi } from "vitest";
import { MagicLinkService } from "./magic-link.service";
import type { RateLimiter } from "./rate-limiter";
import type { Config } from "../config/config";
import type { I18nService } from "../i18n/i18n.service";
import type { MailerService } from "../mail/mailer.service";
import type { UsersService } from "../users/users.service";
import type { Redis } from "ioredis";

it("blocks email sign-in and sends invitations to provider login when disabled", async () => {
  const service = new MagicLinkService(
    {} as Redis,
    { AUTH_MAGIC_LINK: false, WEB_URL: "https://app.example" } as Config,
    {} as RateLimiter,
    {} as UsersService,
    {} as I18nService,
    {} as MailerService,
  );
  const email = "ada@example.com";
  await expect(service.request({ email, ip: "local" })).rejects.toBeInstanceOf(NotFoundError);
  await expect(service.verify("old-link")).rejects.toBeInstanceOf(NotFoundError);
  const id = randomUUID();
  expect(await service.issueLink(email, null, 120, undefined, id)).toBe(
    `https://app.example/login?invite=${id}`,
  );
  expect(await service.issueLink(email, null, 120, `/p/${id}`)).toBe(
    `https://app.example/login?project=${id}`,
  );
});

it("binds resends to the same invitation and leaves independent sign-in links alone", async () => {
  const links = new Map<string, string>();
  const redis = {
    set: (key: string, value: string) => links.set(key, value),
    getdel: (key: string) => {
      const value = links.get(key);
      links.delete(key);
      return value ?? null;
    },
  };
  const acceptInvite = vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false);
  const findOrCreateByEmail = vi.fn().mockResolvedValue({ id: randomUUID() });
  const service = new MagicLinkService(
    redis as unknown as Redis,
    { API_URL: "https://test.example" } as Config,
    {} as RateLimiter,
    { acceptInvite, findOrCreateByEmail } as unknown as UsersService,
    {} as I18nService,
    {} as MailerService,
  );
  const id = randomUUID();
  const issue = async (inviteId?: string) =>
    new URL(
      await service.issueLink("Ada@example.com", null, 120, undefined, inviteId),
    ).searchParams.get("token") ?? "";
  const original = await issue(id),
    resend = await issue(id),
    signIn = await issue();
  await service.verify(resend);
  expect(acceptInvite).toHaveBeenCalledWith(id, "ada@example.com");
  await expect(service.verify(original)).rejects.toBeInstanceOf(UnauthenticatedError);
  await service.verify(signIn);
  expect(acceptInvite).toHaveBeenCalledTimes(2);
  expect(findOrCreateByEmail).toHaveBeenCalledTimes(2);
});
