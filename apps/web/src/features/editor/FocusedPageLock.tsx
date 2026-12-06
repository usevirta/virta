import { useContext, useSyncExternalStore } from "react";
import { FrameModeContext, useFrameModeState } from "../../canvas/frame/frame-mode";
import { readPageLabel } from "../../canvas/frame/frame-props";
import { readNodeBox, sameBox } from "../../canvas/nodes/node-box";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { LockBanner } from "../../locks/LockBanner";
import { usePageLockHolder, usePageSourceDocId } from "../../locks/usePageLock";
import type { SelectionStore } from "../../canvas/selection/selection-store";
import type { BoardId, ProjectDocAccessor } from "@virta/schema";

type Props = { project: ProjectDocAccessor; boardId: BoardId; selection: SelectionStore };

/**
 * The read-only banner over the canvas when the one selected frame shows a page someone else is
 * editing, with "Request control". While a frame is in interaction or edit mode the frame mode banner replaces it (it
 * shows the same indicator, with its own actions, in edit mode).
 */
export function FocusedPageLock({ project, boardId, selection }: Props) {
  const ids = useSyncExternalStore(selection.subscribe, selection.getSnapshot);
  const only = ids.length === 1 ? ids[0] : undefined;
  const node =
    only === undefined ? null : (project.boards.at(boardId)?.record("nodes")?.at(only)?.y ?? null);
  const box = useYValue(node, () => (node ? readNodeBox(node) : null), sameBox) ?? null;
  const pageId = box?.type === "frame" ? box.pageId : undefined;
  const sourceDocId = usePageSourceDocId(pageId);
  const holder = usePageLockHolder(sourceDocId);
  const modes = useContext(FrameModeContext);
  const { mode } = useFrameModeState(modes);
  const t = useT("common");
  const pageName =
    useYValue(project.pages.y, () => readPageLabel(project, pageId)?.name) ??
    t("canvas.frame.untitled");
  if (mode !== "board") return null;
  return (
    <LockBanner
      holder={holder}
      objectId={sourceDocId}
      pageName={pageName}
      {...(only !== undefined && modes
        ? {
            onStart: () => {
              modes.enter(only, "edit");
            },
          }
        : {})}
    />
  );
}
