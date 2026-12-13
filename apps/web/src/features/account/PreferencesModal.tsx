import { RadioGroup } from "radix-ui";
import { initialsOf } from "../../app/layout/initials";
import { useT } from "../../i18n/hooks";
import { LocaleSwitcher } from "../../i18n/LocaleSwitcher";
import { definePanel, type PanelProps } from "../../shell/panels/registry";
import { useUiPrefs, type UiMode } from "../../shell/ui-prefs";
import { Avatar, Button, Icon, Text } from "../../ui";
import { useUser } from "../auth/auth-context";
import { NotificationSettings } from "../settings/NotificationSettings";
import type { UiTheme } from "@virta/schema/ui-prefs";
import type { ReactNode } from "react";
import "./preferences.css";

type Choice<V extends string> = { value: V; label: string; art: ReactNode };

function Choices<V extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: V;
  options: readonly Choice<V>[];
  onChange: (value: V) => void;
}) {
  return (
    <RadioGroup.Root
      className="pref-choices"
      aria-label={label}
      value={value}
      onValueChange={(next) => {
        onChange(next as V);
      }}
    >
      {options.map((option) => (
        <RadioGroup.Item key={option.value} value={option.value} className="pref-choice">
          {option.art}
          <span className="pref-choice__label">
            {option.label}
            {option.value === value ? <Icon name="check" /> : null}
          </span>
        </RadioGroup.Item>
      ))}
    </RadioGroup.Root>
  );
}

/** Miniature of a page in one theme, drawn with the tokens of that theme. */
function ThemeArt({ theme }: { theme: UiTheme }) {
  if (theme === "system") {
    return (
      <span className="pref-art pref-art--split" aria-hidden="true">
        <ThemeArt theme="light" />
        <ThemeArt theme="dark" />
      </span>
    );
  }
  return (
    <span className="pref-art pref-art--theme" data-theme-scope={theme} aria-hidden="true">
      <i />
      <b />
      <b />
    </span>
  );
}

function ModeArt({ mode }: { mode: UiMode }) {
  return (
    <span className={`pref-art pref-art--mode pref-art--${mode}`} aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

/**
 * Account preferences: language, interface theme and mode. Each choice applies at once and is
 * saved to the account. Notification settings join this dialog with the notifications feature.
 */
export function PreferencesModal({ close }: PanelProps) {
  const t = useT("common");
  const user = useUser();
  const { prefs, update } = useUiPrefs();
  return (
    <div className="pref">
      <div className="pref-profile">
        <Avatar
          name={user.name}
          initials={initialsOf(user.name, user.email)}
          color="me"
          size="lg"
        />
        <div>
          <Text variant="title">{user.name}</Text>
          <p className="v-muted">{user.email}</p>
        </div>
      </div>
      <section className="pref-row">
        <div className="pref-row__text">
          <h3 className="v-title">{t("preferences.language.title")}</h3>
          <p className="v-muted">{t("preferences.language.body")}</p>
        </div>
        <LocaleSwitcher variant="segmented" names />
      </section>
      <section className="pref-row pref-row--col">
        <div className="pref-row__text">
          <h3 className="v-title">{t("preferences.theme.title")}</h3>
          <p className="v-muted">{t("preferences.theme.body")}</p>
        </div>
        <Choices<UiTheme>
          label={t("preferences.theme.title")}
          value={prefs.theme}
          onChange={(theme) => {
            update({ theme });
          }}
          options={[
            {
              value: "light",
              label: t("preferences.theme.light"),
              art: <ThemeArt theme="light" />,
            },
            { value: "dark", label: t("preferences.theme.dark"), art: <ThemeArt theme="dark" /> },
            {
              value: "system",
              label: t("preferences.theme.system"),
              art: <ThemeArt theme="system" />,
            },
          ]}
        />
      </section>
      <section className="pref-row pref-row--col">
        <div className="pref-row__text">
          <h3 className="v-title">{t("preferences.mode.title")}</h3>
          <p className="v-muted">{t("preferences.mode.body")}</p>
        </div>
        <Choices<UiMode>
          label={t("preferences.mode.title")}
          value={prefs.mode}
          onChange={(mode) => {
            update({ mode });
          }}
          options={[
            { value: "classic", label: t("shell.mode.classic"), art: <ModeArt mode="classic" /> },
            { value: "focus", label: t("shell.mode.focus"), art: <ModeArt mode="focus" /> },
          ]}
        />
      </section>
      <NotificationSettings />
      <div className="pref-foot">
        <Button variant="primary" onClick={close}>
          {t("preferences.done")}
        </Button>
      </div>
    </div>
  );
}

export const PREFERENCES_PANEL = definePanel({
  id: "account.preferences",
  titleKey: "preferences.title",
  icon: "sliders",
  placement: "modal",
  size: "md",
  component: PreferencesModal,
});
