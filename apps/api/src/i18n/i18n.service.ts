import { Injectable } from "@nestjs/common";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES, isLocale, type Locale } from "@virta/schema";
import { commentMailCatalogs } from "@virta/schema/mail";
import i18next, { type TOptions } from "i18next";
import enEmail from "./catalogs/en/email.json";
import itEmail from "./catalogs/it/email.json";

export const EMAIL_NAMESPACE = "email";

/** Server-side translations for generated text such as emails. Catalogs are bundled, so init is synchronous. */
@Injectable()
export class I18nService {
  private readonly instance = i18next.createInstance();

  constructor() {
    void this.instance.init({
      initAsync: false,
      lng: DEFAULT_LOCALE,
      fallbackLng: DEFAULT_LOCALE,
      supportedLngs: [...SUPPORTED_LOCALES],
      defaultNS: EMAIL_NAMESPACE,
      ns: [EMAIL_NAMESPACE],
      resources: {
        en: { [EMAIL_NAMESPACE]: { ...enEmail, ...commentMailCatalogs.en } },
        it: { [EMAIL_NAMESPACE]: { ...itEmail, ...commentMailCatalogs.it } },
      },
      interpolation: { escapeValue: false },
    });
  }

  /** Translates `key` for a locale; unknown or missing locales use the default one. */
  t(locale: string | null | undefined, key: string, options: TOptions = {}): string {
    const lng: Locale = isLocale(locale) ? locale : DEFAULT_LOCALE;
    return this.instance.t(key, { ...options, lng });
  }
}
