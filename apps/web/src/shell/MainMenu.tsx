import { PREFERENCES_PANEL } from "../features/account/PreferencesModal";
import { useT } from "../i18n/hooks";
import { HELP_PANEL, HELP_SHORTCUT } from "../shortcuts/HelpPanel";
import { formatShortcut } from "../shortcuts/registry";
import { Icon, Menu, useTheme, type MenuEntry } from "../ui";
import { openPanel } from "./panels/registry";
import { useShell } from "./shell-context";
import { useUiPrefs } from "./ui-prefs";

function section(heading: string | undefined, entries: readonly MenuEntry[] | undefined) {
  if (!entries?.length) return [];
  return [...(heading ? [{ heading }] : []), ...entries, { separator: true as const }];
}

/** Logo button with the main menu: workspace, project, interface and account entries. */
export function MainMenu() {
  const t = useT("common");
  const { config, mode, setMode } = useShell();
  const { resolvedTheme } = useTheme();
  const { update } = useUiPrefs();
  const menu = config.menu ?? {};
  const items: MenuEntry[] = [
    ...section(config.workspace?.name, menu.workspace),
    ...section(config.projectName, menu.project),
    {
      label: t("shell.menu.classicMode"),
      checked: mode === "classic",
      onSelect: () => {
        setMode("classic");
      },
    },
    {
      label: t("shell.menu.focusMode"),
      checked: mode === "focus",
      onSelect: () => {
        setMode("focus");
      },
    },
    {
      label: t("shell.theme.dark"),
      checked: resolvedTheme === "dark",
      onSelect: () => {
        update({ theme: resolvedTheme === "dark" ? "light" : "dark" });
      },
    },
    {
      label: t("shell.preferences"),
      icon: "sliders",
      onSelect: () => {
        openPanel(PREFERENCES_PANEL.id);
      },
    },
    {
      label: t("shell.menu.shortcuts"),
      icon: "keyboard",
      shortcut: formatShortcut(HELP_SHORTCUT),
      onSelect: () => {
        openPanel(HELP_PANEL);
      },
    },
    ...(menu.account?.length ? [{ separator: true as const }, ...menu.account] : []),
  ];
  return (
    <Menu
      items={items}
      aria-label={t("shell.mainMenu")}
      trigger={
        <button type="button" className="v-logo" aria-label={t("shell.mainMenu")}>
          <svg viewBox="0 0 22 22" aria-hidden="true" className="v-logo__mark">
            <circle cx="11" cy="11" r="10.5" className="v-logo__disc" />
            <path d="M6.5 7.5c1.5 4 2.8 6.5 4.5 7.5 1.7-1 3-3.5 4.5-7.5" className="v-logo__v" />
          </svg>
          <Icon name="chevD" size="sm" />
        </button>
      }
    />
  );
}
