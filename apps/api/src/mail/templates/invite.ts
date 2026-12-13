import { DEFAULT_LOCALE, isLocale, type GuestPermission } from "@virta/schema";
import { escapeHtml } from "./html";
import type { I18nService } from "../../i18n/i18n.service";
import type { OutgoingMail } from "../mailer.service";

export type InviteMailInput = {
  to: string;
  locale: string;
  link: string;
  inviter: string;
  workspace: string;
  /** Set for a guest invitation to a single project. */
  project?: { name: string; permission: GuestPermission };
};

/**
 * Builds the localized invitation email, to a workspace or (with `project`) to a single project
 * as a guest; the link signs the invitee in.
 */
export function renderInviteMail(i18n: I18nService, input: InviteMailInput): OutgoingMail {
  const locale = isLocale(input.locale) ? input.locale : DEFAULT_LOCALE;
  const { project } = input;
  const names = {
    inviter: input.inviter,
    workspace: input.workspace,
    ...(project
      ? {
          project: project.name,
          permission: i18n.t(locale, `guestInvite.permission.${project.permission}`),
        }
      : {}),
  };
  const t = (key: string) => i18n.t(locale, `invite.${key}`, names);
  const own = (key: string) =>
    i18n.t(locale, `${project ? "guestInvite" : "invite"}.${key}`, names);
  const subject = own("subject");
  const body = own("body");
  const action = own("action");
  const expiry = t(new URL(input.link).searchParams.has("token") ? "expiry" : "providerLogin");
  const ignore = t("ignore");
  const signature = i18n.t(locale, "common.signature");

  const text = [body, "", `${action}: ${input.link}`, "", expiry, ignore, "", signature].join("\n");
  const link = escapeHtml(input.link);
  const html = `<!doctype html>
<html lang="${locale}">
<body style="margin:0;padding:24px;background:#f6f6f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#18181b">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:8px;padding:32px">
<tr><td>
<p style="margin:0 0 24px;font-size:15px;line-height:22px">${escapeHtml(body)}</p>
<p style="margin:0 0 24px"><a href="${link}" style="display:inline-block;padding:10px 18px;background:#18181b;color:#ffffff;text-decoration:none;border-radius:6px;font-size:14px;font-weight:600">${escapeHtml(action)}</a></p>
<p style="margin:0 0 8px;font-size:13px;line-height:20px;color:#52525b">${escapeHtml(expiry)}</p>
<p style="margin:0 0 24px;font-size:13px;line-height:20px;color:#52525b">${escapeHtml(ignore)}</p>
<p style="margin:0;font-size:13px;color:#52525b">${escapeHtml(signature)}</p>
</td></tr>
</table>
</body>
</html>`;
  return { to: input.to, subject, text, html };
}
