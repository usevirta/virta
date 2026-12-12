import {
  Vid,
  type BoardId,
  type NodeId,
  type ProjectDocAccessor,
  type SnapshotId,
  type Target,
} from "@virta/schema";
import { MAX_NAME_LENGTH, readFrameNode, shownSnapshotId } from "@virta/schema/ops";
import { useCallback, useEffect, useState } from "react";
import { useT } from "../../i18n/hooks";
import { useShell } from "../../shell/shell-context";
import { Button, Input, Modal, Stack } from "../../ui";
import { quickAction, saveQuickState, quickStates, type Kind } from "./quick-states";
import type { SelectedElement } from "../../canvas/frame/FrameHost";

const icons = {
  checked: "check",
  open: "expand",
  hover: "cursor",
  focus: "focus",
  value: "type",
} as const;

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  frameId: NodeId;
  pageId: string;
  snapshotId: SnapshotId | null;
  element: SelectedElement;
};
export function QuickStateMenu({ project, boardId, frameId, pageId, snapshotId, element }: Props) {
  const t = useT("common");
  const { store } = useShell();
  const [pending, setPending] = useState<Kind | null>(null);
  const [name, setName] = useState("");
  const [value, setValue] = useState("");
  const { menu, tag } = element;
  const vid = Vid.safeParse(element.vid).data;
  const apply = useCallback(
    (kind: Kind, name: string, value: string) => {
      const frame = readFrameNode(project, boardId, frameId);
      const css = menu?.selector;
      if (
        (!vid && !css) ||
        !frame ||
        frame.pageId !== pageId ||
        shownSnapshotId(project, frame.snapshotId, frame.pageId) !== snapshotId
      )
        return;
      const target: Target = vid
        ? { vid, ...(css ? { fallback: { css } } : {}) }
        : { fallback: { css: css! } };
      const action = quickAction(kind, target, tag, !!menu?.implicitSummary, value);
      saveQuickState(project, boardId, frameId, frame.pageId, snapshotId, name, action);
      setPending(null);
    },
    [project, boardId, frameId, pageId, snapshotId, tag, vid, menu],
  );
  useEffect(() => {
    if (!menu || (!vid && !menu.selector)) return;
    store.openBoardMenu(
      quickStates(tag, menu.inputType, menu.toggle, menu.open).map((kind) => ({
        label: t(`quickState.kind.${kind}`),
        icon: icons[kind],
        onSelect: () => {
          if (snapshotId && kind !== "value") apply(kind, "", "");
          else setPending(kind);
        },
      })),
      menu,
    );
    const opened = store.getState().boardMenu;
    return () => {
      if (store.getState().boardMenu === opened) store.closeBoardMenu();
    };
  }, [menu, vid, tag, snapshotId, t, apply, store]);
  if (!pending) return null;
  return (
    <Modal
      open
      size="sm"
      title={t(`quickState.kind.${pending}`)}
      onOpenChange={(open) => {
        if (!open) setPending(null);
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          apply(pending, name, value);
        }}
      >
        <Stack>
          {!snapshotId && (
            <label>
              {t("snapshots.name")}
              <Input
                required
                maxLength={MAX_NAME_LENGTH}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
          )}
          {pending === "value" && (
            <label>
              {t("quickState.value")}
              <Input value={value} onChange={(e) => setValue(e.target.value)} />
            </label>
          )}
          <Button variant="primary" type="submit" disabled={!snapshotId && !name.trim()}>
            {t("quickState.apply")}
          </Button>
        </Stack>
      </form>
    </Modal>
  );
}
