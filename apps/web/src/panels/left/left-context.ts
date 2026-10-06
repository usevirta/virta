import { createContext, useContext } from "react";
import type { SelectionStore } from "../../canvas/selection/selection-store";
import type { BoardSummary } from "../../features/editor/boards";
import type { ProjectDocAccessor } from "@virta/schema";

/** What the left panel needs from the editor: the document, the active board and the selection. */
export type LeftPanelValue = {
  project: ProjectDocAccessor;
  boards: readonly BoardSummary[];
  /** Active board; null while the project has none. */
  boardId: string | null;
  onBoardChange: (id: string) => void;
  selection: SelectionStore;
  readOnly: boolean;
};

export const LeftPanelContext = createContext<LeftPanelValue | null>(null);

/** The editor state for the left panel; null until the project document is open. */
export function useLeftPanel(): LeftPanelValue | null {
  return useContext(LeftPanelContext);
}
