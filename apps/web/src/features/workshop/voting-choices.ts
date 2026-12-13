import { PageId, ShapeNode, votingChoices, type NodeType } from "@virta/schema";
import { readNodeText, resolveBlockComponent, stickyColorOf } from "@virta/schema/ops";
import { useMemo } from "react";
import {
  readBreakpointName,
  readFrameProps,
  readPageLabel,
  readSnapshotName,
} from "../../canvas/frame/frame-props";
import { useLinkedLibraries } from "../../canvas/frame/linked-libraries";
import { stickyFill } from "../../canvas/whiteboard/nodes/Sticky";
import { useYValue, type YObservable } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { useAssetsSnapshot, useProjectAssets } from "../../panels/left/assets/assets-store";
import { useLeftPanel } from "../../panels/left/left-context";
import type { Workshop } from "./workshop";
import type { IconName } from "../../ui";

const icons: Record<NodeType, IconName> = {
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

function singleLine(value: unknown) {
  return typeof value === "string" ? value.trim().replace(/\s+/gu, " ") : "";
}

export function useVotingChoices({ board, project }: Workshop) {
  const t = useT();
  const assets = useProjectAssets();
  const { assets: images } = useAssetsSnapshot(assets);
  const projectId = useLeftPanel()?.pageOps.projectId ?? assets?.projectId ?? "";
  const linked = useLinkedLibraries(project);
  // A page, snapshot, breakpoint or component can be renamed without touching the board.
  const source = useMemo<YObservable>(() => {
    const targets = [
      board.y,
      project.pages.y,
      project.snapshots.y,
      project.meta.y,
      project.library.y,
    ];
    return {
      observeDeep: (notify) => targets.forEach((target) => target.observeDeep(notify)),
      unobserveDeep: (notify) => targets.forEach((target) => target.unobserveDeep(notify)),
    };
  }, [board, project]);
  return (
    useYValue(
      source,
      () =>
        votingChoices(board).map(({ node, ...choice }) => {
          const { type } = choice;
          let icon = icons[type];
          const color = type === "sticky" ? stickyFill(stickyColorOf(node.get("color"))) : null;
          let label = singleLine(readNodeText(node)) || singleLine(node.get("name"));
          if (type === "frame") {
            const props = readFrameProps(node);
            const page = readPageLabel(project, PageId.safeParse(node.get("pageId")).data);
            const snapshot = readSnapshotName(project, props?.snapshotId ?? null);
            const breakpoint = readBreakpointName(project, props?.viewport.breakpointId);
            const width = Math.round(props?.viewport.width ?? 0);
            const viewport = breakpoint
              ? t("canvas.frame.breakpoint", { name: breakpoint, width })
              : width
                ? t("canvas.frame.customViewport", { width })
                : "";
            label = [label || singleLine(page?.name), singleLine(snapshot), viewport]
              .filter(Boolean)
              .join(" · ");
          } else if (type === "image" && !label) {
            label = singleLine(images.find((image) => image.id === node.get("assetId"))?.name);
          } else if (type === "shape") {
            const ref = ShapeNode.shape.component.safeParse(node.get("component")).data;
            if (ref) {
              icon = "component";
              const resolved = resolveBlockComponent(project, projectId, linked.components, ref);
              if (!resolved.missing)
                label ||= singleLine(resolved.component.name) || resolved.component.tag;
            }
          }
          return { ...choice, icon, color, label };
        }),
      (a, b) => JSON.stringify(a) === JSON.stringify(b),
    ) ?? []
  );
}
