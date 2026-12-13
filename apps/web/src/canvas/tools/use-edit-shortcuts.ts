import { deleteNodes, duplicateNodes, groupNodes, ungroupNodes } from "@virta/schema/ops";
import { useShortcuts } from "../../shortcuts/useShortcut";
import type { DeleteRequests } from "../../doc/node-ops";
import type { Shortcut } from "../../shortcuts/registry";
import type { SelectionStore } from "../selection/selection-store";
import type { BoardId, ProjectDocAccessor } from "@virta/schema";

type Ids = ReturnType<SelectionStore["getSnapshot"]>;

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  selection: SelectionStore;
  readOnly: boolean;
  /** The select tool owns the board; other tools leave these keys alone. */
  active: boolean;
  /** Asks before a delete that takes flows or starting points along; without it deletes run at once. */
  deletes?: DeleteRequests | null;
};

/**
 * Delete, duplicate, group and ungroup on the selection, through the shortcut registry. All of
 * them go through the node operations, so layout locks are respected and each command is one
 * undo step. Viewers get none of them.
 */
export function useEditShortcuts({
  project,
  boardId,
  selection,
  readOnly,
  active,
  deletes = null,
}: Props): void {
  const ready = () => active && !readOnly && selection.getSnapshot().length > 0;
  const command = (
    id: string,
    combo: string,
    order: number,
    run: (ids: Ids) => void,
  ): Shortcut => ({
    id,
    combo,
    group: "edit",
    labelKey: id,
    order,
    when: ready,
    run: () => {
      run(selection.getSnapshot());
    },
  });
  const { duplicate, remove } = selectionActions({ project, boardId, selection, deletes });
  useShortcuts([
    command("edit.duplicate", "mod+d", 10, duplicate),
    command("edit.delete", "delete", 11, remove),
    command("edit.delete", "backspace", 11, remove),
    command("edit.group", "mod+g", 20, (ids) => {
      const group = groupNodes(project, boardId, ids);
      if (group !== null) selection.set([group]);
    }),
    command("edit.ungroup", "mod+shift+g", 21, (ids) => {
      const freed = ungroupNodes(project, boardId, ids);
      if (freed.length > 0) selection.set(freed);
    }),
  ]);
}

export function selectionActions({
  project,
  boardId,
  selection,
  deletes,
}: Pick<Props, "project" | "boardId" | "selection" | "deletes">) {
  // Locked nodes survive a delete, so they stay selected.
  const removed = (ids: readonly string[]) => {
    const gone = new Set(ids);
    selection.set(selection.getSnapshot().filter((id) => !gone.has(id)));
  };
  const remove = (ids: Ids) => {
    if (deletes) deletes.request({ project, boardId, ids, onDeleted: removed });
    else removed(deleteNodes(project, boardId, ids));
  };
  const duplicate = (ids: Ids) => {
    const copies = duplicateNodes(project, boardId, ids);
    if (copies.length > 0) selection.set(copies);
  };
  return { duplicate, remove };
}
