import { useT } from "../i18n/hooks";
import { ToolButton, useTheme } from "../ui";
import { useUiPrefs } from "./ui-prefs";

/** Switches between the light and the dark theme and saves the choice to the account. */
export function ThemeButton() {
  const t = useT("common");
  const { resolvedTheme } = useTheme();
  const { update } = useUiPrefs();
  const dark = resolvedTheme === "dark";
  return (
    <ToolButton
      icon={dark ? "sun" : "moon"}
      label={dark ? t("shell.theme.light") : t("shell.theme.dark")}
      onClick={() => {
        update({ theme: dark ? "light" : "dark" });
      }}
    />
  );
}
