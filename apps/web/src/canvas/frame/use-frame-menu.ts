import { can, transact, type BoardId, type NodeId, type ProjectDocAccessor } from "@virta/schema";
import {
  MAX_NAME_LENGTH,
  deleteNodes,
  duplicateFrameAsBreakpoints,
  duplicateFramePage,
  duplicateStateFrame,
  readFrameNode,
  readBreakpointSettings,
  setFrameBreakpoint,
  readPageSnapshots,
  setFramesSnapshot,
} from "@virta/schema/ops";
import { type PageOpsContext } from "@virta/schema/ops";
import { useCallback } from "react";
import { useErrorMessage } from "../../app/use-error-message";
import { beginRecordingDuplicate } from "../../doc/undo";
import { projectPath } from "../../features/projects/project-schemas";
import { useT } from "../../i18n/hooks";
import { openBoardMenu, type BoardMenuItem, type BoardMenuEntry } from "../../shell/context-menu";
import { openPanel } from "../../shell/panels/registry";
import { useShortcutFormat } from "../../shortcuts/useShortcut";
import { useToast } from "../../ui";
import { selectionActions } from "../tools/use-edit-shortcuts";
import { readPageLabel } from "./frame-props";
import type { FrameModeStore } from "./frame-mode";
import type { DeleteRequests } from "../../doc/node-ops";
import type { SelectionStore } from "../selection/selection-store";

type Props = {
  comment?: () => void;
  openExport?: () => void;
  recordFrame?: (id: NodeId, kind: "source" | "duplicate", discard?: () => void) => void;
  /** Null while the document is not open: there is no menu yet. */
  project: ProjectDocAccessor | null;
  boardId: BoardId | null;
  selection: SelectionStore;
  pageOps: PageOpsContext | null;
  readOnly: boolean;
  /** Starts edit and interaction mode on a frame; without it those two entries are left out. */
  modes?: FrameModeStore;
  /** Starts the prototype viewer on a frame; without it "Present from here" is left out. */
  present?: ((frameId: NodeId) => void) | null;
  /** Asks before a delete that takes flows or starting points along; without it deletes run at once. */
  deletes?: DeleteRequests | null;
};

export function useFrameActions({
  project,
  boardId,
  selection,
  pageOps,
  readOnly,
  present,
  recordFrame,
  openExport,
}: Props) {
  const t = useT("common");
  const toast = useToast();
  const errorMessage = useErrorMessage();
  return useCallback(
    (target: NodeId) => {
      if (!project || !boardId || !pageOps) return null;
      const editable = !readOnly && can(pageOps.role, "editProject");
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

      return {
        present: present
          ? {
              label: t("canvas.frameMenu.present"),
              radialLabel: t("canvas.frameMenu.presentShort"),
              icon: "play",
              onSelect: () => present(target),
            }
          : null,
        record: {
          label: t("recorder.record"),
          radialLabel: t("recorder.recordShort"),
          icon: "record",
          disabled: !editable || !recordFrame,
          onSelect: () => recordFrame?.(target, "source"),
        },
        breakpoints: {
          label: t("canvas.frameMenu.duplicateAsBreakpoint"),
          radialLabel: t("canvas.frameMenu.duplicateAsBreakpointShort"),
          icon: "mobile",
          disabled: !editable,
          onSelect: asBreakpoints,
        },
        duplicate: {
          label: t("canvas.frameMenu.duplicatePage"),
          radialLabel: t("canvas.frameMenu.duplicatePageShort"),
          icon: "duplicate",
          disabled: !editable,
          onSelect: asPages,
        },
        inspect: {
          label: t("shell.tabs.inspect"),
          icon: "inspect",
          onSelect: () => {
            selection.set([target]);
            openPanel("inspector.inspect");
          },
        },
        exportFrame: {
          label: t("canvas.boardMenu.export"),
          icon: "upload",
          disabled: !openExport || !can(pageOps.role, "export"),
          onSelect: openExport,
        },
      } satisfies Record<string, BoardMenuItem | null>;
    },
    [
      project,
      boardId,
      selection,
      pageOps,
      readOnly,
      present,
      recordFrame,
      openExport,
      t,
      toast,
      errorMessage,
    ],
  );
}

/** SelectionLayer selects the clicked frame before dispatch. Batch actions use the selected
 * frames, while inspection, presentation and links refer to the clicked frame. */
export function useFrameMenu(props: Props) {
  const actionsFor = useFrameActions(props);
  const {
    project,
    boardId,
    selection,
    pageOps,
    readOnly,
    deletes = null,
    recordFrame,
    comment,
    modes,
  } = props;
  const t = useT("common");
  const toast = useToast();

  const format = useShortcutFormat();
  const editable = !readOnly && pageOps !== null && can(pageOps.role, "editProject");

  return useCallback(
    (target: NodeId, point: { x: number; y: number }): boolean => {
      if (!project || !boardId || !pageOps) return false;
      const clicked = readFrameNode(project, boardId, target);
      if (!clicked) return false;
      const frames = () =>
        selection.getSnapshot().filter((id) => readFrameNode(project, boardId, id) !== null);

      const actions = actionsFor(target);
      if (!actions) return false;
      const { remove, duplicate } = selectionActions({ project, boardId, selection, deletes });
      const copyLink = async () => {
        const url = new URL(projectPath(pageOps.projectId), window.location.origin);
        url.searchParams.set("board", boardId);
        url.searchParams.set("frame", target);
        try {
          await navigator.clipboard.writeText(url.href);
          toast({ message: t("links.copied"), icon: "link" });
        } catch {
          toast({ message: t("links.copyFailed"), icon: "error" });
        }
      };
      // The states of the selected frames' page (M6-07), checked when every frame shows it; a
      // snapshot that is gone reads as the default state. Frames of several pages share none.
      const selected = frames();
      const targets = selected.includes(target) ? selected : [target];
      const targetFrames = targets.flatMap((id) => readFrameNode(project, boardId, id) ?? []);
      const onePage = targetFrames.every((frame) => frame.pageId === clicked.pageId);
      const snapshots = onePage ? readPageSnapshots(project, clicked.pageId) : [];
      const shows = (snapshotId: string | null) =>
        targetFrames.every(
          (frame) =>
            (snapshots.some((snapshot) => snapshot.id === frame.snapshotId)
              ? frame.snapshotId
              : null) === snapshotId,
        );
      const primary: BoardMenuItem[] = [
        ...(modes
          ? [
              {
                label: t("canvas.frameMenu.edit"),
                radialLabel: t("canvas.frameMenu.editShort"),
                icon: "design" as const,
                shortcut: t("canvas.frameMenu.editShortcut"),
                disabled: !editable,
                onSelect: () => {
                  modes.enter(target, "edit");
                },
              },
              {
                label: t("canvas.frameMenu.interact"),
                icon: "cursorClick" as const,
                shortcut: format("enter"),
                onSelect: () => {
                  modes.enter(target, "interact");
                },
              },
            ]
          : []),
        ...(actions.present ? [actions.present] : []),
      ];
      const recording: BoardMenuItem[] = recordFrame
        ? [
            actions.record,
            {
              label: t("recorder.duplicate"),
              radialLabel: t("recorder.duplicateShort"),
              icon: "duplicate" as const,
              disabled: !editable,
              onSelect: () => {
                const frame = beginRecordingDuplicate(project, () =>
                  duplicateStateFrame(project, boardId, target),
                );
                if (frame)
                  recordFrame(frame.id, "duplicate", () => {
                    transact(project.doc, "system", () =>
                      deleteNodes(project, boardId, [frame.id]),
                    );
                    if (selection.getSnapshot().includes(frame.id)) selection.set([target]);
                  });
              },
            },
          ]
        : [];
      const breakpoints = readBreakpointSettings(project).breakpoints;
      const commentItem: BoardMenuItem = {
        label: t("canvas.boardMenu.commentHere"),
        radialLabel: t("canvas.tools.comment"),
        icon: "comment",
        disabled: !comment || !can(pageOps.role, "comment"),
        onSelect: comment,
      };
      const deleteItem: BoardMenuItem = {
        label: t("canvas.frameMenu.delete"),
        icon: "trash",
        danger: true,
        shortcut: format("backspace"),
        disabled: !editable,
        onSelect: () => remove(frames()),
      };
      const entries: BoardMenuEntry[] = [
        ...primary,
        ...(modes || actions.present ? [{ separator: true as const }] : []),
        ...recording,
        {
          label: t("canvas.frameMenu.snapshot"),
          icon: "layers",
          disabled: !editable || !onePage,
          items: [
            {
              label: t("snapshots.default"),
              checked: shows(null),
              onSelect: () => setFramesSnapshot(project, boardId, targets, null),
            },
            ...snapshots.map((snapshot) => ({
              label: snapshot.name,
              checked: shows(snapshot.id),
              onSelect: () => setFramesSnapshot(project, boardId, targets, snapshot.id),
            })),
          ],
        },
        {
          label: t("canvas.boardMenu.breakpoint"),
          icon: "breakpoint",
          disabled: !editable || !breakpoints.length || targetFrames.some((frame) => frame.locked),
          items: breakpoints.map(({ id, name, width }) => ({
            label: t("canvas.frame.breakpoint", { name, width }),
            checked: targetFrames.every((frame) => frame.viewport.breakpointId === id),
            onSelect: () =>
              transact(project.doc, "user", () => {
                for (const frameId of targets) setFrameBreakpoint(project, boardId, frameId, id);
              }),
          })),
        },
        actions.breakpoints,
        actions.duplicate,
        { separator: true },
        commentItem,
        actions.inspect,
        actions.exportFrame,
        { label: t("canvas.boardMenu.copy"), icon: "link", onSelect: () => void copyLink() },
        { separator: true },
        deleteItem,
      ];
      openBoardMenu(entries, point, [
        ...primary,
        ...recording.slice(0, 1),
        commentItem,
        {
          label: t("left.pages.duplicate"),
          icon: "duplicate",
          disabled: !editable,
          onSelect: () => duplicate(frames()),
        },
        deleteItem,
      ]);
      return true;
    },
    [
      project,
      boardId,
      selection,
      pageOps,
      editable,
      toast,
      actionsFor,
      format,
      t,
      deletes,
      recordFrame,
      comment,
      modes,
    ],
  );
}
