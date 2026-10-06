import { describe, expect, it } from "vitest";
import { I18nService } from "./i18n.service";

describe("I18nService", () => {
  const service = new I18nService();

  it("translates with interpolation per locale", () => {
    expect(service.t("en", "invite.subject", { inviter: "Ada", workspace: "Lab" })).toBe(
      "Ada invited you to Lab on Virta",
    );
    expect(service.t("it", "invite.subject", { inviter: "Ada", workspace: "Lab" })).toBe(
      "Ada ti ha invitato in Lab su Virta",
    );
  });

  it("falls back to en for a missing locale or an unsupported one", () => {
    expect(service.t(null, "common.signature")).toBe("The Virta team");
    expect(service.t("de", "common.signature")).toBe("The Virta team");
  });

  it("applies plural forms in both locales", () => {
    const opts = (count: number) => ({ count, project: "P" });
    expect(service.t("en", "mention.subject", opts(1))).toBe("You have 1 new mention in P");
    expect(service.t("en", "mention.subject", opts(2))).toBe("You have 2 new mentions in P");
    expect(service.t("it", "mention.subject", opts(1))).toBe("Hai 1 nuova menzione in P");
    expect(service.t("it", "mention.subject", opts(2))).toBe("Hai 2 nuove menzioni in P");
  });
});
