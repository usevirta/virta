import { describe, expect, it } from "vitest";
import { I18nService } from "../../i18n/i18n.service";
import { escapeHtml } from "./html";
import { renderMagicLinkMail } from "./magic-link";

const i18n = new I18nService();
const link = "http://localhost:3101/auth/magic-link/verify?token=abc&x=1";

describe("renderMagicLinkMail", () => {
  it("renders English by default with the link in both bodies", () => {
    const mail = renderMagicLinkMail(i18n, {
      to: "a@example.com",
      locale: "",
      link,
      ttlSeconds: 900,
    });
    expect(mail.subject).toBe("Your sign-in link for Virta");
    expect(mail.text).toContain(link);
    expect(mail.text).toContain("15 minutes");
    expect(mail.html).toContain(`href="${escapeHtml(link)}"`);
    expect(mail.html).toContain('lang="en"');
  });

  it("renders Italian for locale it", () => {
    const mail = renderMagicLinkMail(i18n, {
      to: "a@example.com",
      locale: "it",
      link,
      ttlSeconds: 60,
    });
    expect(mail.subject).toBe("Il tuo link di accesso a Virta");
    expect(mail.text).toContain("1 minuto");
    expect(mail.html).toContain("Accedi a Virta");
  });

  it("escapes HTML", () => {
    expect(escapeHtml(`<a href="x">'&'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;",
    );
  });
});
