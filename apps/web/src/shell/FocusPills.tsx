import { useT } from "../i18n/hooks";
import { formatShortcut } from "../shortcuts/registry";
import { ToolButton } from "../ui";
import { Breadcrumb } from "./Breadcrumb";
import { MainMenu } from "./MainMenu";
import { ModeSwitch } from "./ModeSwitch";
import { ProjectActions } from "./ProjectActions";
import { useShell, useShellState } from "./shell-context";
import { ThemeButton } from "./ThemeButton";

export const NAV_SHORTCUT = "alt+l";

/**
 * Focus pills: the file pill (menu, breadcrumb, navigation card, mode switch) top left and the
 * people pill (save status, notifications, presence, zoom, theme, Present, Share) top right.
 */
export function FocusPills() {
  const t = useT("common");
  const { config, store } = useShell();
  const navOpen = useShellState((state) => state.navOpen);
  return (
    <>
      <div className="fc-pill fc-file">
        <MainMenu />
        <Breadcrumb />
        <ToolButton
          icon="layers"
          label={t("shell.nav.toggle")}
          kbd={formatShortcut(NAV_SHORTCUT)}
          active={navOpen}
          aria-expanded={navOpen}
          onClick={() => {
            store.setNavOpen(!navOpen);
          }}
        />
        <ModeSwitch />
      </div>
      <div className="fc-pill fc-people">
        {config.saveStatus ? <span className="shell-save">{config.saveStatus}</span> : null}
        {config.notifications}
        {config.presence}
        {config.zoom}
        <ThemeButton />
        <ProjectActions />
      </div>
    </>
  );
}
