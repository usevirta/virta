import { isLocale } from "@virta/schema/locales";
import { useTranslation } from "react-i18next";
import { formatDate, formatNumber } from "./format";
import { DEFAULT_LOCALE, setLocale, type Locale, type Namespace } from "./index";

/** Translation function for a namespace; loads the catalog on first use. */
export function useT(namespace: Namespace = "common") {
  return useTranslation(namespace).t;
}

/** Active locale and the setter that switches it without a reload. */
export function useLocale(): { locale: Locale; setLocale: (locale: Locale) => Promise<void> } {
  const { i18n } = useTranslation();
  const language = i18n.resolvedLanguage;
  return { locale: isLocale(language) ? language : DEFAULT_LOCALE, setLocale };
}

/** Date and number formatting bound to the active locale. */
export function useFormat() {
  const { locale } = useLocale();
  return {
    date: (value: Date | number, options?: Intl.DateTimeFormatOptions) =>
      formatDate(value, locale, options),
    number: (value: number, options?: Intl.NumberFormatOptions) =>
      formatNumber(value, locale, options),
  };
}
