import { useSyncExternalStore } from "react";
import { readNodeBox, sameBox } from "../../canvas/nodes/node-box";
import { useYValue } from "../../collab/useYValue";
import { LockIndicator } from "../../locks/LockIndicator";
import { usePageLockHolder, usePageSourceDocId } from "../../locks/usePageLock";
import type { SelectionStore } from "../../canvas/selection/selection-store";
import type { BoardId, ProjectDocAccessor } from "@virta/schema";

type Props = { project: ProjectDocAccessor; boardId: BoardId; selection: SelectionStore };

/**
 * The read-only banner over the canvas when the one selected frame shows a page someone else is
 * editing. Edit mode (M1-26) shows the same indicator, with its own actions, while editing.
 */
export function FocusedPageLock({ project, boardId, selection }: Props) {
  const ids = useSyncExternalStore(selection.subscribe, selection.getSnapshot);
  const only = ids.length === 1 ? ids[0] : undefined;
  const node =
    only === undefined ? null : (project.boards.at(boardId)?.record("nodes")?.at(only)?.y ?? null);
  const box = useYValue(node, () => (node ? readNodeBox(node) : null), sameBox) ?? null;
  const pageId = box?.type === "frame" ? box.pageId : undefined;
  const holder = usePageLockHolder(usePageSourceDocId(pageId));
  return <LockIndicator holder={holder} variant="banner" />;
}
