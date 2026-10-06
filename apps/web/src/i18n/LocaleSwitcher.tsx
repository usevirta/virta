import { SUPPORTED_LOCALES, isLocale } from "@virta/schema/locales";
import { useId } from "react";
import { useLocale, useT } from "./hooks";

/** Plain accessible language picker; the design system restyles it later. */
export function LocaleSwitcher() {
  const t = useT("common");
  const { locale, setLocale } = useLocale();
  const id = useId();

  return (
    <div>
      <label htmlFor={id}>{t("locale.label")}</label>{" "}
      <select
        id={id}
        value={locale}
        onChange={(event) => {
          const next = event.target.value;
          if (isLocale(next)) void setLocale(next);
        }}
      >
        {SUPPORTED_LOCALES.map((code) => (
          <option key={code} value={code}>
            {t(`locale.name.${code}`)}
          </option>
        ))}
      </select>
    </div>
  );
}
