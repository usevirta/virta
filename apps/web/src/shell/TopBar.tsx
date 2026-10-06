import { useT } from "../i18n/hooks";
import { Breadcrumb } from "./Breadcrumb";
import { MainMenu } from "./MainMenu";
import { ModeSwitch } from "./ModeSwitch";
import { ProjectActions } from "./ProjectActions";
import { useShell } from "./shell-context";
import { ThemeButton } from "./ThemeButton";

/**
 * Classic top bar: logo menu and breadcrumb on the left, tools in the middle, then save status,
 * notifications, presence, mode switch, theme, Present and Share.
 */
export function TopBar() {
  const t = useT("common");
  const { config } = useShell();
  return (
    <header className="cl-top">
      <div className="cl-top__l">
        <MainMenu />
        <Breadcrumb />
      </div>
      <div className="cl-top__c">
        {config.tools ? (
          <div className="v-toolgroup" role="toolbar" aria-label={t("shell.tools")}>
            {config.tools}
          </div>
        ) : null}
      </div>
      <div className="cl-top__r">
        {config.saveStatus ? <span className="shell-save">{config.saveStatus}</span> : null}
        {config.notifications}
        {config.presence}
        <span className="v-tooldiv" aria-hidden="true" />
        <ModeSwitch />
        <ThemeButton />
        <ProjectActions />
      </div>
    </header>
  );
}
