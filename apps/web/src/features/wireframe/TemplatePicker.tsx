import { BoardId } from "@virta/schema";
import { insertWireframeTemplate, wireframeTemplates, type TemplateId } from "@virta/schema/ops";
import { screenToBoard } from "../../canvas/coords";
import { useT } from "../../i18n/hooks";
import { useLeftPanel } from "../../panels/left/left-context";
import { definePanel, openPanel, type PanelProps } from "../../shell/panels/registry";
import { Button, Icon, type IconName } from "../../ui";
import type { CameraStore } from "../../canvas/camera";
import type { ToolStore } from "../../canvas/tools/tool-store";
import "./templates.css";

const icons = {
  login: "lock",
  listDetail: "layoutCol",
  checkout: "layers",
  dashboard: "layoutGrid",
  settings: "settings",
} satisfies Record<TemplateId, IconName>;
type Target = { camera: CameraStore; tools: ToolStore; boardId: string };
const panelId = "wireframe.templates";
export function openTemplates(params: Target) {
  openPanel(panelId, params);
}

export function TemplatePicker({ params, close }: PanelProps<Target>) {
  const panel = useLeftPanel();
  const t = useT();
  const boardId = BoardId.safeParse(panel?.boardId).data;
  if (!panel || !params || panel.readOnly || !boardId || params.boardId !== boardId) return null;
  const { camera, tools } = params;
  const choose = (template: TemplateId) => {
    const { width, height } = camera.getViewport();
    const center = screenToBoard({ x: width / 2, y: height / 2 }, camera.getSnapshot());
    const id = insertWireframeTemplate(panel.project, boardId, template, center, (key) =>
      t(`wireframe.starters.${key}`),
    );
    if (!id) return;
    tools.reset();
    panel.selection.set([id]);
    close();
    camera.zoomToSelection();
  };
  return (
    <div className="wf-templates">
      {(Object.keys(wireframeTemplates) as TemplateId[]).map((template) => (
        <Button key={template} className="wf-template" onClick={() => choose(template)}>
          <Icon name={icons[template]} />
          <span>
            {t(`wireframe.starters.${template}`)}
            <span className="wf-template__screens">
              {wireframeTemplates[template]
                .map((screen) => t(`wireframe.starters.${screen.title}`))
                .join(" → ")}
            </span>
          </span>
          <Icon name="arrowRight" />
        </Button>
      ))}
    </div>
  );
}

definePanel<Target>({
  id: panelId,
  titleKey: "wireframe.fromTemplate",
  icon: "wireframe",
  placement: "modal",
  size: "md",
  component: TemplatePicker,
});
