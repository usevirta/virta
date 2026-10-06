import { deleteNodes, duplicateNodes, groupNodes, ungroupNodes } from "../../doc/node-ops";
import { useShortcuts } from "../../shortcuts/useShortcut";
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
};

/**
 * Delete, duplicate, group and ungroup on the selection, through the shortcut registry. All of
 * them go through the node operations, so layout locks are respected and each command is one
 * undo step. Viewers get none of them.
 */
export function useEditShortcuts({ project, boardId, selection, readOnly, active }: Props): void {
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
  // Locked nodes survive a delete, so they stay selected.
  const remove = (ids: Ids) => {
    const removed = new Set(deleteNodes(project, boardId, ids));
    selection.set(ids.filter((id) => !removed.has(id)));
  };
  useShortcuts([
    command("edit.duplicate", "mod+d", 10, (ids) => {
      const copies = duplicateNodes(project, boardId, ids);
      if (copies.length > 0) selection.set(copies);
    }),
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
