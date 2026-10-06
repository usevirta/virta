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

  it("renders Italian for locale it", () => {
    const mail = renderInviteMail(i18n, { ...base, locale: "it" });
    expect(mail.subject).toBe("Ada <b> ti ha invitato in Studio su Virta");
    expect(mail.text).toContain("Apri Virta");
  });
});
