import { describe, expect, it } from "vitest";
import { I18nService } from "../../i18n/i18n.service";
import { renderInviteMail } from "./invite";

const i18n = new I18nService();
const base = {
  to: "a@example.com",
  link: "http://localhost:3101/auth/magic-link/verify?token=abc&x=1",
  inviter: "Ada <b>",
  workspace: "Studio",
};

describe("renderInviteMail", () => {
  it("renders English by default and escapes names in the HTML body", () => {
    const mail = renderInviteMail(i18n, { ...base, locale: "" });
    expect(mail.subject).toBe("Ada <b> invited you to Studio on Virta");
    expect(mail.text).toContain(base.link);
    expect(mail.html).toContain("Ada &lt;b&gt; invited you");
    expect(mail.html).toContain("token=abc&amp;x=1");
    expect(mail.html).toContain('lang="en"');
  });

  it("asks the recipient to sign in when the invitation contains no magic link", () => {
    const mail = renderInviteMail(i18n, {
      ...base,
      locale: "en",
      link: "https://app.example/login?invite=abc",
    });
    expect(mail.text).toContain("Sign in with the account");
    expect(mail.text).not.toContain("works once");
  });

  it("renders Italian for locale it", () => {
    const mail = renderInviteMail(i18n, { ...base, locale: "it" });
    expect(mail.subject).toBe("Ada <b> ti ha invitato in Studio su Virta");
    expect(mail.text).toContain("Apri Virta");
  });

  it("renders a guest invitation to a project with its permission", () => {
    const project = { name: "Checkout", permission: "comment" as const };
    const en = renderInviteMail(i18n, { ...base, locale: "en", project });
    expect(en.subject).toBe("Ada <b> shared Checkout with you on Virta");
    expect(en.text).toContain("as a guest to the project Checkout in Studio");
    expect(en.text).toContain("view it and leave comments");
    expect(en.text).toContain("Open the project");
    const it = renderInviteMail(i18n, { ...base, locale: "it", project });
    expect(it.subject).toBe("Ada <b> ha condiviso Checkout con te su Virta");
    expect(it.text).toContain("lasciare commenti");
  });
});
