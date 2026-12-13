import { can } from "@virta/schema";
import { useState } from "react";
import { useT } from "../i18n/hooks";
import { useLeftPanel } from "../panels/left/left-context";
import { definePanel } from "../shell/panels/registry";
import { Button, Icon, Row, RowLabel } from "../ui";
import { BreakpointsSettings } from "./BreakpointsSettings";
import { ImportsSettings } from "./ImportsSettings";
import { PROJECT_SETTINGS_PANEL } from "./settings-panel";
import { VisualEditorSettings } from "./VisualEditorSettings";
import "./settings.css";

/** The project settings dialog; sections join the nav as their features land (imports, editor...). */
function ProjectSettings() {
  const t = useT("common");
  const panel = useLeftPanel();
  const [section, setSection] = useState<"breakpoints" | "imports" | "editor" | "danger">(
    "breakpoints",
  );
  if (!panel) return null;
  const readOnly = panel.readOnly || !can(panel.pageOps.role, "editProject");
  return (
    <div className="ws-set">
      <nav className="ws-set__nav" aria-label={t("settings.sections")}>
        <Row
          as="button"
          active={section === "breakpoints"}
          aria-current={section === "breakpoints" ? "true" : undefined}
          icon="desktop"
          onClick={() => {
            setSection("breakpoints");
          }}
        >
          <RowLabel>{t("settings.breakpoints.title")}</RowLabel>
        </Row>
        <Row
          as="button"
          active={section === "imports"}
          aria-current={section === "imports" ? "true" : undefined}
          icon="download"
          onClick={() => {
            setSection("imports");
          }}
        >
          <RowLabel>{t("settings.imports.title")}</RowLabel>
        </Row>
        <Row
          as="button"
          active={section === "editor"}
          aria-current={section === "editor" ? "true" : undefined}
          icon="design"
          onClick={() => {
            setSection("editor");
          }}
        >
          <RowLabel>{t("settings.visualEditor.title")}</RowLabel>
        </Row>
        <Row
          as="button"
          active={section === "danger"}
          aria-current={section === "danger" ? "true" : undefined}
          icon="warning"
          onClick={() => setSection("danger")}
        >
          <RowLabel>{t("danger.title")}</RowLabel>
        </Row>
      </nav>
      <div className="ws-set__main">
        {readOnly ? (
          <p className="ws-note v-muted">
            <Icon name="lock" size="sm" />
            {t("settings.readOnly")}
          </p>
        ) : null}
        {section === "danger" ? (
          <>
            <div className="ws-sh">
              <h3 className="v-h2">{t("danger.title")}</h3>
              <p className="v-muted">{t("danger.hint")}</p>
            </div>
            <div className="ws-danger-box">
              <div>
                <div className="v-title">{t("danger.archive")}</div>
                <p className="v-muted">{t("danger.body")}</p>
              </div>
              <Button
                variant="danger"
                disabled={readOnly || !panel.archive}
                onClick={panel.archive}
              >
                <Icon name="folder" />
                {t("danger.archive")}
              </Button>
            </div>
          </>
        ) : section === "breakpoints" ? (
          <BreakpointsSettings project={panel.project} readOnly={readOnly} />
        ) : section === "imports" ? (
          <ImportsSettings project={panel.project} readOnly={readOnly} />
        ) : (
          <VisualEditorSettings project={panel.project} readOnly={readOnly} />
        )}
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
