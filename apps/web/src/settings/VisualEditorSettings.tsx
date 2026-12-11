import {
  readVisualEditorSettings,
  sameVisualEditorSettings,
  setWriteTailwind,
  type VisualEditorSettings as Settings,
} from "@virta/schema/ops";
import { useYValue } from "../collab/useYValue";
import { useT } from "../i18n/hooks";
import { Icon, Toggle, useToast } from "../ui";
import type { ProjectDocAccessor } from "@virta/schema";

type Props = { project: ProjectDocAccessor; readOnly: boolean };

const OFF: Settings = { writeTailwind: false, tailwindImport: false, writesTailwind: false };

/** The same button as each mode writes it (mock workspace.js, Visual editor section). */
const TAILWIND_SAMPLE = 'class="px-7 h-13 rounded-md bg-brand"';
const MANAGED_SAMPLE = 'class="virta-p4yb7n2c"';
const MANAGED_RULE = ".virta-p4yb7n2c { padding: 0 28px; height: 52px }";
const BUTTON_OPEN = "<button ";
const BUTTON_CLOSE = ">";

/**
 * Settings · Visual editor (02 · ProjectSettings.visualEditor): whether style edits become
 * Tailwind utility classes or managed CSS. The switch appears only once the project imports
 * Tailwind; without it the visual editor always writes managed CSS.
 */
export function VisualEditorSettings({ project, readOnly }: Props) {
  const t = useT("common");
  const toast = useToast();
  const meta = useYValue(
    project.meta.y,
    () => readVisualEditorSettings(project),
    sameVisualEditorSettings,
  );
  const imports = useYValue(
    project.imports.y,
    () => readVisualEditorSettings(project),
    sameVisualEditorSettings,
  );
  const settings = { ...(meta ?? OFF), tailwindImport: imports?.tailwindImport ?? false };
  const writes = settings.writeTailwind && settings.tailwindImport;
  return (
    <>
      <div className="ws-sh">
        <h3 className="v-h2">{t("settings.visualEditor.title")}</h3>
        <p className="v-muted">{t("settings.visualEditor.body")}</p>
      </div>
      <div className="ws-opt">
        <div className="ws-opt__t">
          <div className="v-title">{t("settings.visualEditor.tailwind")}</div>
          <p className="v-muted">{t("settings.visualEditor.tailwindBody")}</p>
          {settings.tailwindImport ? null : (
            <p className="ws-opt__warn">
              <Icon name="info" size="sm" />
              {t("settings.visualEditor.noTailwind")}
            </p>
          )}
        </div>
        {settings.tailwindImport ? (
          <Toggle
            label={t("settings.visualEditor.tailwind")}
            checked={settings.writeTailwind}
            disabled={readOnly}
            onChange={(event) => {
              const on = event.currentTarget.checked;
              if (!setWriteTailwind(project, on)) return;
              toast({
                message: on
                  ? t("settings.visualEditor.nowTailwind")
                  : t("settings.visualEditor.nowManaged"),
                icon: "check",
              });
            }}
          />
        ) : null}
      </div>
      <div className="ws-opt ws-opt--static">
        <div className="ws-opt__t">
          <div className="v-title">{t("settings.visualEditor.output")}</div>
          <div className="ws-preview-code v-mono" data-testid="visual-editor-output">
            {BUTTON_OPEN}
            <b>{writes ? TAILWIND_SAMPLE : MANAGED_SAMPLE}</b>
            {BUTTON_CLOSE}
            {writes ? null : (
              <>
                <br />
                <span className="v-faint">{t("settings.visualEditor.managedComment")}</span>{" "}
                <b>{MANAGED_RULE}</b>
              </>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
