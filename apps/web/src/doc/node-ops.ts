import { deleteNodes, nodeDeletionImpact, type NodeDeletionImpact } from "@virta/schema/ops";
import { createContext } from "react";
import type { BoardId, NodeId, ProjectDocAccessor } from "@virta/schema";

export type DeleteNodesRequest = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  ids: readonly NodeId[];
  /** Called with the removed ids once the nodes are gone (not when the user cancels). */
  onDeleted?: (removed: NodeId[]) => void;
};

export type PendingDelete = DeleteNodesRequest & { impact: NodeDeletionImpact };

/**
 * Deletes on the board go through here: a delete that takes flows or starting points along waits
 * for the user to confirm the warning that lists them (02 · Deletions); any other runs at once.
 * Either way the delete is one `deleteNodes` call, so one undo restores everything.
 */
export type DeleteRequests = {
  request: (request: DeleteNodesRequest) => void;
  /** The delete waiting for confirmation, if any. */
  getSnapshot: () => PendingDelete | null;
  subscribe: (listener: () => void) => () => void;
  confirm: () => void;
  cancel: () => void;
};

function run({ project, boardId, ids, onDeleted }: DeleteNodesRequest): void {
  const removed = deleteNodes(project, boardId, ids);
  onDeleted?.(removed);
}

export function createDeleteRequests(): DeleteRequests {
  let pending: PendingDelete | null = null;
  const listeners = new Set<() => void>();
  const set = (next: PendingDelete | null) => {
    pending = next;
    for (const listener of listeners) listener();
  };
  return {
    request(request) {
      const impact = nodeDeletionImpact(request.project, request.boardId, request.ids);
      if (impact.flows.length === 0 && impact.startingPoints.length === 0) {
        run(request);
        return;
      }
      set({ ...request, impact });
    },
    getSnapshot: () => pending,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    confirm() {
      const current = pending;
      if (!current) return;
      set(null);
      run(current);
    },
    cancel() {
      if (pending) set(null);
    },
  };
}

/** The delete requests of the open editor; without it deletes run at once (tests, viewers). */
export const DeleteRequestsContext = createContext<DeleteRequests | null>(null);
