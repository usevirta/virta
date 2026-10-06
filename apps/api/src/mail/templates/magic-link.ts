import { DEFAULT_LOCALE, isLocale } from "@virta/schema";
import { escapeHtml } from "./html";
import type { I18nService } from "../../i18n/i18n.service";
import type { OutgoingMail } from "../mailer.service";

export type MagicLinkMailInput = { to: string; locale: string; link: string; ttlSeconds: number };

/** Builds the localized sign-in email. */
export function renderMagicLinkMail(i18n: I18nService, input: MagicLinkMailInput): OutgoingMail {
  const locale = isLocale(input.locale) ? input.locale : DEFAULT_LOCALE;
  const t = (key: string, options?: Record<string, unknown>) =>
    i18n.t(locale, `magicLink.${key}`, options);
  const subject = t("subject");
  const intro = t("intro");
  const action = t("action");
  const expiry = t("expiry", { count: Math.max(1, Math.ceil(input.ttlSeconds / 60)) });
  const ignore = t("ignore");
  const signature = i18n.t(locale, "common.signature");

  const text = [intro, "", `${action}: ${input.link}`, "", expiry, ignore, "", signature].join(
    "\n",
  );
  const link = escapeHtml(input.link);
  const html = `<!doctype html>
<html lang="${locale}">
<body style="margin:0;padding:24px;background:#f6f6f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#18181b">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:480px;margin:0 auto;background:#ffffff;border-radius:8px;padding:32px">
<tr><td>
<p style="margin:0 0 24px;font-size:15px;line-height:22px">${escapeHtml(intro)}</p>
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
