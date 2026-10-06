import { useT } from "../i18n/hooks";
import { Segmented } from "../ui";
import { useShell } from "./shell-context";
import type { UiMode } from "./ui-prefs";

/** Classic / Focus selector of the top bar and the Focus file pill (also Mod+\). */
export function ModeSwitch() {
  const t = useT("common");
  const { mode, setMode } = useShell();
  return (
    <Segmented<UiMode>
      className="v-modeswitch"
      aria-label={t("shell.mode.label")}
      value={mode}
      onValueChange={setMode}
      options={[
        { value: "classic", label: t("shell.mode.classic"), icon: "classic" },
        { value: "focus", label: t("shell.mode.focus"), icon: "focus" },
      ]}
    />
  );
}
