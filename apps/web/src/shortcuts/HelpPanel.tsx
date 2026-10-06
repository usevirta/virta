import { useT } from "../i18n/hooks";
import { definePanel } from "../shell/panels/registry";
import { Kbd, Text } from "../ui";
import { SHORTCUT_GROUPS, type ShortcutGroup } from "./registry";
import { useRegisteredShortcuts, useShortcutFormat } from "./useShortcut";
import "./help.css";

export const HELP_PANEL = "help.shortcuts";
/** Shift+/ on most layouts; the registry matches the typed character. */
export const HELP_SHORTCUT = "?";

type Row = { key: string; label: string; keys: readonly string[] };

function HelpList() {
  const t = useT("common");
  const format = useShortcutFormat();
  const shortcuts = useRegisteredShortcuts();
  const modifier = format("mod+x").replace(/\+?x$/i, "");
  const gestures: Record<ShortcutGroup, Row[]> = {
    tools: [],
    edit: [],
    arrange: [],
    panels: [],
    help: [],
    view: [
      { key: "pan", label: t("shortcuts.gestures.pan"), keys: [t("shortcuts.gestures.panKeys")] },
      {
        key: "zoom",
        label: t("shortcuts.gestures.zoom"),
        keys: [t("shortcuts.gestures.zoomKeys", { modifier })],
      },
    ],
  };
  const sections = SHORTCUT_GROUPS.map((group) => ({
    group,
    rows: [
      ...shortcuts
        .filter((shortcut) => shortcut.group === group)
        .map((shortcut) => ({
          key: shortcut.id,
          label: t(`shortcuts.actions.${shortcut.labelKey}`),
          keys: [...new Set(shortcut.combos.map(format))],
        })),
      ...gestures[group],
    ],
  })).filter((section) => section.rows.length > 0);
  return (
    <div className="kb">
      {sections.map(({ group, rows }) => (
        <section key={group} className="kb__group" aria-labelledby={`kb-${group}`}>
          <Text as="h3" variant="label" id={`kb-${group}`} className="kb__heading">
            {t(`shortcuts.groups.${group}`)}
          </Text>
          <ul className="kb__rows">
            {rows.map((row) => (
              <li key={row.key} className="kb__row">
                <span>{row.label}</span>
                <span className="kb__keys">
                  {row.keys.map((keys) => (
                    <Kbd key={keys}>{keys}</Kbd>
                  ))}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

definePanel({
  id: HELP_PANEL,
  titleKey: "shortcuts.title",
  icon: "keyboard",
  placement: "modal",
  size: "lg",
  component: HelpList,
});
