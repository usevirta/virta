import { BoardId, Page, type NodeId, type PageId, type ProjectDocAccessor } from "@virta/schema";
import { useSyncExternalStore } from "react";
import { readNodeBox, sameBox } from "../../canvas/nodes/node-box";
import { useYValue } from "../../collab/useYValue";
import type { SelectionStore } from "../../canvas/selection/selection-store";

export type CodePage = {
  id: PageId;
  name: string;
  kind: Page["kind"];
  sourceDocId: string;
  /** The selected frame showing the page. */
  frameId: NodeId;
};

const NO_SELECTION = () => () => undefined;
const EMPTY: readonly NodeId[] = [];
const NONE = () => EMPTY;

const samePage = (a: CodePage | null, b: CodePage | null) =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.id === b.id &&
    a.frameId === b.frameId &&
    a.name === b.name &&
    a.kind === b.kind &&
    a.sourceDocId === b.sourceDocId);

/**
 * The page the code editor shows: the page of the one selected frame on the active board
 * (as in the mock); nothing when the selection is empty, multiple, or not a frame.
 */
export function useCodePage(
  project: ProjectDocAccessor | null,
  boardId: string | null,
  selection: SelectionStore | null,
): CodePage | null {
  const ids = useSyncExternalStore(
    selection?.subscribe ?? NO_SELECTION,
    selection?.getSnapshot ?? NONE,
  );
  const only = ids.length === 1 ? ids[0] : undefined;
  const board = BoardId.safeParse(boardId);
  const node =
    project === null || !board.success || only === undefined
      ? null
      : (project.boards.at(board.data)?.record("nodes")?.at(only)?.y ?? null);
  const box = useYValue(node, () => (node ? readNodeBox(node) : null), sameBox) ?? null;
  const pageId = box?.type === "frame" ? (box.pageId ?? null) : null;
  return (
    useYValue(
      project?.pages.y ?? null,
      () => {
        if (project === null || pageId === null || only === undefined) return null;
        const parsed = Page.safeParse(project.pages.get(pageId));
        if (!parsed.success) return null;
        const { id, name, kind, sourceDocId } = parsed.data;
        return { id, name, kind, sourceDocId, frameId: only };
      },
      samePage,
    ) ?? null
  );
}
