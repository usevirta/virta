import { createContext, useContext } from "react";
import type { PrototypeStore } from "../../canvas/prototype/prototype-store";
import type { SelectionStore } from "../../canvas/selection/selection-store";
import type { DeleteRequests } from "../../doc/node-ops";
import type { NodeId, ProjectDocAccessor } from "@virta/schema";
import type { PageOpsContext, BoardSummary } from "@virta/schema/ops";

/** What the left panel needs from the editor: the document, the active board and the selection. */
export type LeftPanelValue = {
  project: ProjectDocAccessor;
  workspaceId?: string;
  boards: readonly BoardSummary[];
  /** Active board; null while the project has none. */
  boardId: string | null;
  onBoardChange: (id: string) => void;
  selection: SelectionStore;
  readOnly: boolean;
  archive?: (() => void) | undefined;
  openExport?: () => void;
  peerCount?: number;
  recordFrame?: (id: NodeId) => void;
  /** Page operations (create, rename, duplicate, delete) bound to the project, role and API. */
  pageOps: PageOpsContext;
  /** Prototype view state of the open board (selected flow, Present); absent outside an editor. */
  prototype?: PrototypeStore;
  /** Asks before a delete that takes flows or starting points along (inspector actions). */
  deletes?: DeleteRequests;
  /** Shows a node: opens its board, selects it and zooms to it (asset usages). */
  reveal?: (target: { boardId: string; nodeId: string }) => void;
};

export const LeftPanelContext = createContext<LeftPanelValue | null>(null);

/** The editor state for the left panel; null until the project document is open. */
export function useLeftPanel(): LeftPanelValue | null {
  return useContext(LeftPanelContext);
}
