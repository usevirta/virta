import {
  markWireframe,
  readWireframe,
  setWhiteboardFields,
  STICKY_COLORS,
  stickyColorOf,
} from "@virta/schema/ops";
import { TOKENS_PANEL } from "../../features/tokens/tokens-panel";
import { openComparison } from "../../features/wireframe/CompareView";
import { openBrief } from "../../features/wireframe/WireframePanel";
import { TIMER, VOTING } from "../../features/workshop/workshop";
import { useT } from "../../i18n/hooks";
import {
  isBoardAction,
  openBoardMenu,
  type BoardMenuEntry,
  type BoardMenuItem,
} from "../../shell/context-menu";
import { isPanelOpen, openPanel } from "../../shell/panels/registry";
import { useShortcutFormat } from "../../shortcuts/useShortcut";
import { useCameraStore } from "../camera-hooks";
import { placeInSection } from "../containers/group-ops";
import { PROTOTYPE_TAB } from "../prototype/FlowArrows";
import { placeSticky } from "../tools/sticky-tool";
import { selectionActions } from "../tools/use-edit-shortcuts";
import { useSelfUserId } from "../whiteboard/author";
import type { SelectionStore } from "./selection-store";
import type { DeleteRequests } from "../../doc/node-ops";
import type { CommentPinActions } from "../../features/comments/CommentPins";
import type { Point } from "../coords";
import type { ToolStore } from "../tools/tool-store";
import type { BoardId, NodeId, ProjectDocAccessor } from "@virta/schema";
import type { RefObject } from "react";

export type BoardActions = {
  tools: ToolStore;
  deletes?: DeleteRequests;
  pins?: RefObject<CommentPinActions | null>;
  canComment: boolean;
  spotlight?: { spotlighting: boolean; spotlight: (on: boolean) => void };
};

export function useBoardMenu(
  project: ProjectDocAccessor,
  boardId: BoardId,
  selection: SelectionStore,
  readOnly: boolean,
  edit: ((id: NodeId) => boolean) | undefined,
  actions?: BoardActions,
) {
  const t = useT("common");
  const format = useShortcutFormat();
  const author = useSelfUserId();
  const camera = useCameraStore();
  const { duplicate, remove } = selectionActions({
    project,
    boardId,
    selection,
    deletes: actions?.deletes,
  });

  function canvas(point: Point, world: Point) {
    const links = isPanelOpen(PROTOTYPE_TAB);
    const pins = actions?.pins?.current;
    const follow = actions?.spotlight;
    const sticky: BoardMenuItem = {
      label: t("canvas.boardMenu.sticky"),
      radialLabel: t("canvas.boardMenu.stickyShort"),
      icon: "sticky",
      disabled: readOnly,
      onSelect: () => {
        const note = placeInSection(project, boardId, () =>
          placeSticky(project, boardId, world, author),
        );
        selection.set([note.id]);
        edit?.(note.id);
      },
    };
    const comment: BoardMenuItem = {
      label: t("canvas.boardMenu.comment"),
      radialLabel: t("canvas.tools.comment"),
      icon: "comment",
      disabled: !actions?.canComment || !pins,
      onSelect: () => pins?.createAt(world),
    };
    const frame: BoardMenuItem = {
      label: t("canvas.boardMenu.frame"),
      radialLabel: t("canvas.boardMenu.frameShort"),
      icon: "frame",
      disabled: readOnly || !actions,
      onSelect: () => actions?.tools.set("frame"),
    };
    const fit: BoardMenuItem = {
      label: t("canvas.zoom.fit"),
      radialLabel: t("versions.fit"),
      icon: "fit",
      shortcut: format("shift+1"),
      onSelect: camera.zoomToFit,
    };
    const prototype: BoardMenuItem = {
      label: t("canvas.boardMenu.links"),
      radialLabel: t("canvas.boardMenu.linksShort"),
      checked: links,
      onSelect: () => openPanel(links ? "inspector.design" : PROTOTYPE_TAB),
    };
    const tokens: BoardMenuItem = {
      label: t("canvas.tools.tokens"),
      radialLabel: t("versions.tokens"),
      icon: "token",
      onSelect: () => openPanel(TOKENS_PANEL),
    };
    openBoardMenu(
      [
        sticky,
        comment,
        frame,
        { separator: true },
        fit,
        prototype,
        {
          label: t("canvas.boardMenu.resolved"),
          checked: pins?.showResolved ?? false,
          disabled: !pins,
          onSelect: () => pins?.toggleResolved(),
        },
        { separator: true },
        tokens,
        {
          label: t("canvas.boardMenu.whiteboard"),
          icon: "vote",
          items: [
            { label: t("workshop.voting"), icon: "vote", onSelect: () => openPanel(VOTING) },
            { label: t("workshop.timer"), icon: "timer", onSelect: () => openPanel(TIMER) },
            {
              label: follow?.spotlighting ? t("follow.stopSpotlight") : t("follow.spotlightMe"),
              icon: follow?.spotlighting ? "stop" : "spotlight",
              disabled: !follow,
              onSelect: () => follow?.spotlight(!follow.spotlighting),
            },
            {
              label: t("canvas.boardMenu.allComments"),
              icon: "comment",
              onSelect: () => openPanel("comments.panel"),
            },
          ],
        },
      ],
      point,
      [sticky, comment, frame, fit, { ...prototype, icon: "flow" }, tokens],
    );
  }

  function nodeMenu(
    target: NodeId,
    point: Point,
    annotation: BoardMenuItem | null,
    rename: () => void,
    selectContents: () => void,
  ) {
    const node = project.boards.at(boardId)?.record("nodes")?.at(target)?.y;
    if (!node) return false;
    const disabled = readOnly || node.get("locked") === true;
    const entries: BoardMenuEntry[] = [];
    switch (node.get("type")) {
      case "sticky": {
        const color = stickyColorOf(node.get("color"));
        entries.push(
          {
            label: t("canvas.boardMenu.edit"),
            icon: "text",
            disabled: disabled || !edit,
            onSelect: () => edit?.(target),
          },
          {
            label: t("whiteboard.sticky.color"),
            icon: "fill",
            disabled,
            items: STICKY_COLORS.map((value) => ({
              label: t(`whiteboard.sticky.colors.${value}`),
              checked: value === color,
              onSelect: () => setWhiteboardFields(project, boardId, target, { color: value }),
            })),
          },
          {
            label: t("canvas.boardMenu.vote"),
            icon: "vote",
            disabled: readOnly,
            onSelect: () => {
              selection.set([target]);
              openPanel(VOTING);
            },
          },
        );
        if (annotation) entries.push({ ...annotation, disabled });
        break;
      }
      case "section": {
        const marked = node.get("role") === "wireframe";
        const section = { boardId, nodeId: target };
        entries.push(
          { label: t("left.pages.rename"), icon: "text", disabled, onSelect: rename },
          { label: t("canvas.boardMenu.contents"), icon: "select", onSelect: selectContents },
          {
            label: marked ? t("canvas.boardMenu.brief") : t("wireframe.mark"),
            icon: "wireframe",
            disabled: !marked && disabled,
            onSelect: () => {
              if (!marked) markWireframe(project, boardId, target, true);
              openBrief(section);
            },
          },
        );
        if (marked && readWireframe(node)?.proposals.some((p) => p.status === "active"))
          entries.push({
            label: t("wireframe.compare"),
            icon: "layoutCol",
            onSelect: () => openComparison(section),
          });
        break;
      }
      case "image":
        entries.push({
          label: t("canvas.boardMenu.assets"),
          icon: "asset",
          onSelect: () => openPanel("assets.panel", { assetId: node.get("assetId") }),
        });
        break;
      default:
        return false;
    }
    entries.push(
      {
        label: t("canvas.boardMenu.commentHere"),
        radialLabel: t("canvas.tools.comment"),
        icon: "comment",
        disabled: !actions?.canComment,
        onSelect: () => actions?.tools.set("comment"),
      },
      { separator: true },
      {
        label: t("left.pages.duplicate"),
        icon: "duplicate",
        shortcut: format("mod+d"),
        disabled: readOnly,
        onSelect: () => duplicate(selection.getSnapshot()),
      },
      {
        label: t("canvas.frameMenu.delete"),
        icon: "trash",
        danger: true,
        shortcut: format("backspace"),
        disabled,
        onSelect: () => remove(selection.getSnapshot()),
      },
    );
    openBoardMenu(
      entries,
      point,
      entries
        .filter(isBoardAction)
        .filter((item) => !item.items && !item.disabled)
        .slice(0, 6),
    );
    return true;
  }
  return { canvas, nodeMenu };
}
