// The core tabs are defined first: the design tab below replaces the shell's placeholder.
import "../../../shell/panels/core-panels";
import { BoardId, can } from "@virta/schema";
import { useSyncExternalStore } from "react";
import { useYValue } from "../../../collab/useYValue";
import { useSelectedElement } from "../../../editor/visual/useSelectedElement";
import { useT } from "../../../i18n/hooks";
import { definePanel } from "../../../shell/panels/registry";
import { EmptyState } from "../../../ui";
import { useLeftPanel } from "../../left/left-context";
import { BoardProperties } from "../BoardProperties";
import { EmailWarnings } from "../EmailWarnings";
import { BoardTokenPreview, FrameModes } from "../FrameModes";
import { FrameModeSwitch } from "../FrameModeSwitch";
import { FrameProperties } from "../FrameProperties";
import { FrameSnapshot } from "../FrameSnapshot";
import { GroupProperties } from "../GroupProperties";
import { BoardDetails, FrameActions } from "../InspectorSections";
import { OrphanWarnings } from "../OrphanWarnings";
import { PageAttachments } from "../PageAttachments";
import { FrameTemplateData } from "../PageDatasets";
import { PageProperties } from "../PageProperties";
import {
  ConnectorProperties,
  SectionProperties,
  ShapeProperties,
  FreehandProperties,
  StickyProperties,
  TextProperties,
} from "../WhiteboardProperties";
import { ElementDesign } from "./ElementDesign";
// Property panels register themselves, in tab order.
import "./ContentPanel";
import "./ComponentPanel";
import "./LayoutPanel";
import "./DimensionsPanel";
import "./SpacingPanel";
import "./AppearancePanel";
import "./TypographyPanel";
import "./StructurePanel";
import "../right.css";
import "./design.css";

const NOBODY = () => () => undefined;
const NONE: readonly never[] = [];

/**
 * The Design tab: the properties of the selected node. A single frame shows its frame properties;
 * other node types fill this tab with their own sections as they land. While a frame is in edit
 * mode the tab is the visual editor (04 · Visual editor): the property panels of the element
 * selected in the frame, or an invitation to pick one.
 */
export function DesignTab() {
  const t = useT("common");
  const visual = useSelectedElement();
  const panel = useLeftPanel();
  const ids = useSyncExternalStore(
    panel?.selection.subscribe ?? NOBODY,
    panel?.selection.getSnapshot ?? (() => NONE),
  );
  const boardId = BoardId.safeParse(panel?.boardId);
  const only = ids.length === 1 ? ids[0] : undefined;
  const node =
    panel && boardId.success && only !== undefined
      ? (panel.project.boards.at(boardId.data)?.record("nodes")?.at(only)?.y ?? null)
      : null;
  const type = useYValue(node, () => (node ? node.get("type") : null));
  if (visual.status === "element") return <ElementDesign element={visual.element} />;
  if (visual.status === "pick") {
    return (
      <EmptyState
        icon="target"
        title={t("design.element.pickTitle")}
        className="shell-tab-empty"
        data-testid="design-pick"
      >
        {t("design.element.pickBody")}
      </EmptyState>
    );
  }
  if (panel && boardId.success && only !== undefined && type === "frame") {
    return (
      <>
        <FrameModeSwitch frameId={only} />
        <FrameProperties
          project={panel.project}
          boardId={boardId.data}
          frameId={only}
          readOnly={panel.readOnly}
        />
        <FrameModes
          project={panel.project}
          boardId={boardId.data}
          frameId={only}
          readOnly={panel.readOnly}
        />
        <PageProperties
          project={panel.project}
          boardId={boardId.data}
          frameId={only}
          pageOps={panel.pageOps}
          readOnly={panel.readOnly}
        />
        <PageAttachments
          project={panel.project}
          boardId={boardId.data}
          frameId={only}
          pageOps={panel.pageOps}
          readOnly={panel.readOnly}
        />
        <FrameSnapshot
          project={panel.project}
          boardId={boardId.data}
          frameId={only}
          readOnly={panel.readOnly}
        />
        <FrameTemplateData
          project={panel.project}
          boardId={boardId.data}
          frameId={only}
          readOnly={panel.readOnly}
        />
        <OrphanWarnings project={panel.project} boardId={boardId.data} frameId={only} />
        <EmailWarnings project={panel.project} boardId={boardId.data} frameId={only} />
        <FrameActions panel={panel} boardId={boardId.data} frameId={only} />
      </>
    );
  }
  const Whiteboard =
    type === "sticky"
      ? StickyProperties
      : type === "text"
        ? TextProperties
        : type === "shape"
          ? ShapeProperties
          : type === "freehand"
            ? FreehandProperties
            : type === "connector"
              ? ConnectorProperties
              : type === "section"
                ? SectionProperties
                : type === "group"
                  ? GroupProperties
                  : null;
  if (panel && boardId.success && only !== undefined && Whiteboard) {
    return (
      <Whiteboard
        project={panel.project}
        boardId={boardId.data}
        nodeId={only}
        readOnly={panel.readOnly || !can(panel.pageOps.role, "editProject")}
      />
    );
  }
  return (
    <>
      {panel && boardId.success && ids.length === 0 ? (
        <>
          <BoardProperties
            project={panel.project}
            boardId={boardId.data}
            readOnly={panel.readOnly}
          />
          <BoardTokenPreview project={panel.project} />
          <BoardDetails panel={panel} boardId={boardId.data} />
        </>
      ) : (
        <EmptyState
          icon="design"
          title={t("shell.tabs.nothingSelected")}
          className="shell-tab-empty"
        >
          {t("shell.tabs.designEmpty")}
        </EmptyState>
      )}
    </>
  );
}

definePanel({
  id: "inspector.design",
  titleKey: "shell.tabs.design",
  icon: "design",
  placement: "inspector-tab",
  order: 10,
  component: DesignTab,
});
