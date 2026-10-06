import { describe, expect, it } from "vitest";
import { formatDate, formatNumber } from "./format";
import { createI18n, resolveLocale } from "./index";

describe("resolveLocale", () => {
  it("prefers the user preference, then storage, then the browser, then en", () => {
    expect(resolveLocale({ user: "it", stored: "en", browser: ["en-US"] })).toBe("it");
    expect(resolveLocale({ user: null, stored: "it", browser: ["en-US"] })).toBe("it");
    expect(resolveLocale({ stored: null, browser: ["fr-FR", "it-IT"] })).toBe("it");
    expect(resolveLocale({ browser: ["fr-FR"] })).toBe("en");
    expect(resolveLocale({})).toBe("en");
  });

  it("ignores unsupported values at every level", () => {
    expect(resolveLocale({ user: "de", stored: "fr", browser: ["it"] })).toBe("it");
  });
});

describe("catalogs", () => {
  it("falls back to en when a key is missing in it", async () => {
    const i18n = await createI18n("it");
    await i18n.loadNamespaces("common");
    i18n.addResourceBundle("en", "common", { onlyInEnglish: "English only" }, true);
    expect(i18n.t("onlyInEnglish")).toBe("English only");
    expect(i18n.t("app.tagline")).toBe("Progetta, prototipa e pubblica da un'unica tela.");
  });

  it("applies plural forms in en", async () => {
    const i18n = await createI18n("en");
    expect(i18n.t("items.count", { count: 1 })).toBe("1 item");
    expect(i18n.t("items.count", { count: 3 })).toBe("3 items");
  });

  it("applies plural forms in it", async () => {
    const i18n = await createI18n("it");
    expect(i18n.t("items.count", { count: 1 })).toBe("1 elemento");
    expect(i18n.t("items.count", { count: 3 })).toBe("3 elementi");
    expect(i18n.t("items.count", { count: 1_000_000 })).toBe("1000000 di elementi");
  });

  it("translates every shared error code in both locales", async () => {
    const codes = [
      "unauthenticated",
      "forbidden",
      "not_found",
      "validation",
      "conflict",
      "locked",
      "orphaned_refs",
      "rate_limited",
      "internal",
    ];
    for (const lng of ["en", "it"] as const) {
      const i18n = await createI18n(lng);
      await i18n.loadNamespaces("errors");
      for (const code of codes) {
        expect(i18n.exists(`errors:${code}`, { lng, fallbackLng: false })).toBe(true);
      }
    }
  });

  it("formats dates through Intl with the interpolation locale", async () => {
    const i18n = await createI18n("it");
    const date = new Date(Date.UTC(2026, 2, 4, 12));
    expect(i18n.t("demo.lastEdited", { date })).toContain(
      new Intl.DateTimeFormat("it").format(date),
    );
  });
});

describe("format", () => {
  it("uses the active locale for numbers and dates", () => {
    expect(formatNumber(1234.5, "en")).toBe("1,234.5");
    expect(formatNumber(1234.5, "it")).toBe("1234,5");
    const date = new Date(Date.UTC(2026, 2, 4, 12));
    expect(formatDate(date, "en", { dateStyle: "long", timeZone: "UTC" })).toBe("March 4, 2026");
    expect(formatDate(date, "it", { dateStyle: "long", timeZone: "UTC" })).toBe("4 marzo 2026");
  });
});
