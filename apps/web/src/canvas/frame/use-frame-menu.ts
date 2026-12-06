import { can, type BoardId, type NodeId, type ProjectDocAccessor } from "@virta/schema";
import {
  MAX_NAME_LENGTH,
  deleteNodes,
  duplicateFrameAsBreakpoints,
  duplicateFramePage,
  readFrameNode,
} from "@virta/schema/ops";
import { type PageOpsContext } from "@virta/schema/ops";
import { useCallback } from "react";
import { useErrorMessage } from "../../app/use-error-message";
import { useT } from "../../i18n/hooks";
import { openBoardMenu, type BoardMenuEntry } from "../../shell/context-menu";
import { useShortcutFormat } from "../../shortcuts/useShortcut";
import { useToast } from "../../ui";
import { readPageLabel } from "./frame-props";
import type { DeleteRequests } from "../../doc/node-ops";
import type { SelectionStore } from "../selection/selection-store";

type Props = {
  /** Null while the document is not open: there is no menu yet. */
  project: ProjectDocAccessor | null;
  boardId: BoardId | null;
  selection: SelectionStore;
  pageOps: PageOpsContext | null;
  readOnly: boolean;
  /** Asks before a delete that takes flows or starting points along; without it deletes run at once. */
  deletes?: DeleteRequests | null;
};

/**
 * The right-click menu of frames (03 · Frame, mock `frameItems`): Duplicate as breakpoint,
 * Duplicate page and Delete, shown as a context menu in Classic and as the radial menu in Focus.
 * It acts on every selected frame; the selection layer selects the clicked frame first when it
 * was not selected. Returns the handler for `SelectionLayer`'s `onContextMenu`.
 */
export function useFrameMenu({
  project,
  boardId,
  selection,
  pageOps,
  readOnly,
  deletes = null,
}: Props) {
  const t = useT("common");
  const toast = useToast();
  const errorMessage = useErrorMessage();
  const format = useShortcutFormat();
  const editable = !readOnly && pageOps !== null && can(pageOps.role, "editProject");

  return useCallback(
    (target: NodeId, point: { x: number; y: number }): boolean => {
      if (!project || !boardId || !pageOps) return false;
      if (!readFrameNode(project, boardId, target)) return false;
      const frames = () =>
        selection.getSnapshot().filter((id) => readFrameNode(project, boardId, id) !== null);

      const asBreakpoints = () => {
        const created = frames().flatMap((id) => duplicateFrameAsBreakpoints(project, boardId, id));
        if (created.length === 0) {
          toast({ message: t("canvas.frameMenu.allBreakpointsShown"), icon: "breakpoint" });
          return;
        }
        selection.set(created.map((frame) => frame.id));
        toast({
          message: t("canvas.frameMenu.addedBreakpoints", { count: created.length }),
          icon: "breakpoint",
        });
      };

      const asPages = () => {
        const sources = frames();
        void (async () => {
          const copies: NodeId[] = [];
          for (const id of sources) {
            const frame = readFrameNode(project, boardId, id);
            if (!frame) continue;
            const original =
              readPageLabel(project, frame.pageId)?.name ?? t("canvas.frame.untitled");
            const name = t("left.pages.copyName", { name: original }).slice(0, MAX_NAME_LENGTH);
            try {
              const copy = await duplicateFramePage(pageOps, boardId, id, name);
              copies.push(copy.frame.id);
              toast({ message: t("canvas.frameMenu.duplicatedPage", { name }), icon: "duplicate" });
            } catch (error) {
              toast({ message: errorMessage(error), icon: "error" });
              break;
            }
          }
          if (copies.length > 0) selection.set(copies);
        })();
      };

      const remove = () => {
        const done = (ids: readonly NodeId[]) => {
          const removed = new Set<string>(ids);
          selection.set(selection.getSnapshot().filter((id) => !removed.has(id)));
        };
        const ids = frames();
        if (deletes) deletes.request({ project, boardId, ids, onDeleted: done });
        else done(deleteNodes(project, boardId, ids));
      };

      const entries: BoardMenuEntry[] = [
        {
          label: t("canvas.frameMenu.duplicateAsBreakpoint"),
          radialLabel: t("canvas.frameMenu.duplicateAsBreakpointShort"),
          icon: "mobile",
          disabled: !editable,
          onSelect: asBreakpoints,
        },
        {
          label: t("canvas.frameMenu.duplicatePage"),
          radialLabel: t("canvas.frameMenu.duplicatePageShort"),
          icon: "duplicate",
          disabled: !editable,
          onSelect: asPages,
        },
        { separator: true },
        {
          label: t("canvas.frameMenu.delete"),
          icon: "trash",
          danger: true,
          shortcut: format("backspace"),
          disabled: !editable,
          onSelect: remove,
        },
      ];
      openBoardMenu(entries, point);
      return true;
    },
    [project, boardId, selection, pageOps, editable, toast, errorMessage, format, t, deletes],
  );
}
