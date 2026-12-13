import { BoardId, type NodeType } from "@virta/schema";
import { useSyncExternalStore } from "react";
import { readSnapshotName } from "../../canvas/frame/frame-props";
import { useYValue } from "../../collab/useYValue";
import { useSelectedElement } from "../../editor/visual/useSelectedElement";
import { useT } from "../../i18n/hooks";
import { useLeftPanel } from "../left/left-context";
import { readPages } from "../left/pages-model";
import type { IconName } from "../../ui";

export type InspectorHeading = { icon: IconName; title: string };

const NOBODY = () => () => undefined;
const NONE: readonly never[] = [];

const NODE_ICON: Record<NodeType, IconName> = {
  frame: "frame",
  section: "section",
  group: "layers",
  sticky: "sticky",
  text: "text",
  shape: "rect",
  connector: "connector",
  freehand: "scribble",
  image: "image",
};

type Raw = { type: NodeType; name: string; page: string; snapshot: string | null } | null;

const sameRaw = (a: Raw, b: Raw) => JSON.stringify(a) === JSON.stringify(b);

/**
 * What the inspector card heading names (the mock's context header): the element edited in a
 * frame, the selected node, a count for a multiple selection, or the board when nothing is selected.
 */
export function useInspectorHeading(): InspectorHeading | null {
  const t = useT("common");
  const panel = useLeftPanel();
  const visual = useSelectedElement();
  const ids = useSyncExternalStore(
    panel?.selection.subscribe ?? NOBODY,
    panel?.selection.getSnapshot ?? (() => NONE),
  );
  const boardId = BoardId.safeParse(panel?.boardId);
  const only = ids.length === 1 ? ids[0] : undefined;
  const board = panel && boardId.success ? panel.project.boards.at(boardId.data) : undefined;
  const raw = useYValue(
    board?.y ?? null,
    (): Raw => {
      const node = only === undefined ? undefined : board?.record("nodes")?.at(only)?.y;
      if (!panel || !node) return null;
      const type = node.get("type") as NodeType;
      const pageId = node.get("pageId");
      const name = node.get("name");
      const snapshotId = node.get("snapshotId");
      const page =
        typeof pageId === "string" ? readPages(panel.project).find((p) => p.id === pageId) : null;
      return {
        type,
        name: typeof name === "string" ? name : "",
        page: page?.name ?? "",
        snapshot:
          typeof snapshotId === "string"
            ? readSnapshotName(panel.project, snapshotId as Parameters<typeof readSnapshotName>[1])
            : null,
      };
    },
    sameRaw,
  );

  if (visual.status === "element") return { icon: "target", title: visual.element.tag };
  if (ids.length > 1)
    return { icon: "select", title: t("shell.heading.items", { count: ids.length }) };
  if (raw) {
    if (raw.type === "frame") {
      const page = raw.page || raw.name || t("canvas.frame.untitled");
      return {
        icon: "frame",
        title: `${page} · ${raw.snapshot ?? t("canvas.frame.defaultState")}`,
      };
    }
    return {
      icon: NODE_ICON[raw.type],
      title: raw.name || t(`left.layers.type.${raw.type}`),
    };
  }
  const name = panel?.boards.find((entry) => entry.id === panel.boardId)?.name;
  return name === undefined ? null : { icon: "board", title: name };
}
