import { can } from "@virta/schema";
import { useT } from "../i18n/hooks";
import { useLeftPanel } from "../panels/left/left-context";
import { definePanel } from "../shell/panels/registry";
import { Icon, Row, RowLabel } from "../ui";
import { BreakpointsSettings } from "./BreakpointsSettings";
import { PROJECT_SETTINGS_PANEL } from "./settings-panel";
import "./settings.css";

/** The project settings dialog; sections join the nav as their features land (imports, editor...). */
function ProjectSettings() {
  const t = useT("common");
  const panel = useLeftPanel();
  if (!panel) return null;
  const readOnly = panel.readOnly || !can(panel.pageOps.role, "editProject");
  return (
    <div className="ws-set">
      <nav className="ws-set__nav" aria-label={t("settings.sections")}>
        <Row as="button" active aria-current="true" icon="desktop">
          <RowLabel>{t("settings.breakpoints.title")}</RowLabel>
        </Row>
      </nav>
      <div className="ws-set__main">
        {readOnly ? (
          <p className="ws-note v-muted">
            <Icon name="lock" size="sm" />
            {t("settings.readOnly")}
          </p>
        ) : null}
        <BreakpointsSettings project={panel.project} readOnly={readOnly} />
      </div>
    </div>
  );
}

definePanel({
  id: PROJECT_SETTINGS_PANEL,
  titleKey: "settings.title",
  icon: "settings",
  placement: "modal",
  size: "lg",
  component: ProjectSettings,
});
