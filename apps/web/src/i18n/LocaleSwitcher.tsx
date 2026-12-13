import { SUPPORTED_LOCALES, isLocale } from "@virta/schema/locales";
import { Segmented, Select } from "../ui";
import { useLocale, useT } from "./hooks";

export type LocaleSwitcherProps = {
  /** `select` for toolbars, `segmented` for spots with room for both codes in view. */
  variant?: "select" | "segmented";
  /** Segmented only: show the language names instead of the two-letter codes. */
  names?: boolean;
};

/** Language picker built from the design system; the choice applies without a reload. */
export function LocaleSwitcher({ variant = "select", names }: LocaleSwitcherProps) {
  const t = useT("common");
  const { locale, setLocale } = useLocale();

  if (variant === "segmented") {
    return (
      <Segmented
        aria-label={t("locale.label")}
        value={locale}
        onValueChange={(next) => {
          void setLocale(next);
        }}
        options={SUPPORTED_LOCALES.map((code) => ({
          value: code,
          label: names ? t(`locale.name.${code}`) : code.toUpperCase(),
        }))}
      />
    );
  }

  return (
    <Select
      size="sm"
      aria-label={t("locale.label")}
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
    </Select>
  );
}
