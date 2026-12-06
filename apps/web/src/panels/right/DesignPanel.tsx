// The core tabs are defined first: the design tab below replaces the shell's placeholder.
import "../../shell/panels/core-panels";
import { BoardId } from "@virta/schema";
import { useSyncExternalStore } from "react";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { definePanel } from "../../shell/panels/registry";
import { EmptyState } from "../../ui";
import { useLeftPanel } from "../left/left-context";
import { FrameProperties } from "./FrameProperties";
import { FrameSnapshot } from "./FrameSnapshot";
import { GroupProperties } from "./GroupProperties";
import { FrameTemplateData } from "./PageDatasets";
import {
  ConnectorProperties,
  SectionProperties,
  ShapeProperties,
  StickyProperties,
  TextProperties,
} from "./WhiteboardProperties";
import "./right.css";

const NOBODY = () => () => undefined;
const NONE: readonly never[] = [];

/**
 * The Design tab: the properties of the selected node. A single frame shows its frame properties;
 * other node types fill this tab with their own sections as they land.
 */
function DesignPanel() {
  const t = useT("common");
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
  if (panel && boardId.success && only !== undefined && type === "frame") {
    return (
      <>
        <FrameProperties
          project={panel.project}
          boardId={boardId.data}
          frameId={only}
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
        readOnly={panel.readOnly}
      />
    );
  }
  return (
    <EmptyState icon="design" title={t("shell.tabs.nothingSelected")} className="shell-tab-empty">
      {t("shell.tabs.designEmpty")}
    </EmptyState>
  );
}

definePanel({
  id: "inspector.design",
  titleKey: "shell.tabs.design",
  icon: "design",
  placement: "inspector-tab",
  order: 10,
  component: DesignPanel,
});
