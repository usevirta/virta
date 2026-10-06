import { SUPPORTED_LOCALES } from "@virta/schema/locales";
import { useAuth, useUser } from "../../features/auth/auth-context";
import { useLocale, useT } from "../../i18n/hooks";
import { useUiPrefs } from "../../shell/ui-prefs";
import { Avatar, Menu, useTheme, useToast, type MenuEntry } from "../../ui";
import { useErrorMessage } from "../use-error-message";
import { initialsOf } from "./initials";

/** Account menu: who is signed in, theme, language and sign out. */
export function UserMenu() {
  const t = useT("common");
  const user = useUser();
  const { signOut } = useAuth();
  const { resolvedTheme } = useTheme();
  const { update } = useUiPrefs();
  const { locale, setLocale } = useLocale();
  const toast = useToast();
  const errorMessage = useErrorMessage();

  const items: MenuEntry[] = [
    { heading: user.name },
    { separator: true },
    {
      label: t("layout.darkTheme"),
      icon: "moon",
      checked: resolvedTheme === "dark",
      onSelect: () => {
        update({ theme: resolvedTheme === "dark" ? "light" : "dark" });
      },
    },
    {
      label: t("layout.language"),
      icon: "globe",
      items: SUPPORTED_LOCALES.map((code) => ({
        label: t(`locale.name.${code}`),
        checked: code === locale,
        onSelect: () => {
          void setLocale(code);
        },
      })),
    },
    { separator: true },
    {
      label: t("layout.signOut"),
      icon: "logout",
      onSelect: () => {
        signOut().catch((error: unknown) => {
          toast({ message: errorMessage(error), icon: "error" });
        });
      },
    },
  ];

  return (
    <Menu
      items={items}
      placement="bottom-end"
      aria-label={t("layout.userMenu")}
      trigger={
        <button type="button" className="app-user" aria-label={t("layout.userMenu")}>
          <Avatar name={user.name} initials={initialsOf(user.name, user.email)} color="me" />
        </button>
      }
    />
  );
}
