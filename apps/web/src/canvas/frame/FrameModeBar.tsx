import { can } from "@virta/schema";
import { readBreakpointSettings, readFrameNode, sameBreakpointSettings } from "@virta/schema/ops";
import { useContext, useEffect } from "react";
import { useYValue } from "../../collab/useYValue";
import { activeBreakpoint } from "../../editor/visual/breakpoint";
import { useVisualUndo } from "../../editor/visual/useVisualUndo";
import { useT } from "../../i18n/hooks";
import { LockBanner } from "../../locks/LockBanner";
import {
  PageLocksContext,
  usePageLock,
  usePageLockHolder,
  usePageSourceDocId,
} from "../../locks/usePageLock";
import { useShortcutFormat, useShortcuts } from "../../shortcuts/useShortcut";
import { Badge, Button, Icon, Kbd, Tooltip } from "../../ui";
import { useFrameModeState, useFrameModeSync, type FrameModeStore } from "./frame-mode";
import { readPageLabel } from "./frame-props";
import type { SelectionStore } from "../selection/selection-store";
import type { BoardId, NodeId, ProjectDocAccessor } from "@virta/schema";
import type { ReactNode } from "react";
import "../../locks/locks.css";
import "./frame-mode.css";

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  selection: SelectionStore;
  modes: FrameModeStore;
  /** Off while another tool owns the pointer: Enter does not start interaction mode. */
  enabled: boolean;
};

/** Private-use placeholder that marks where the bold page name goes in a translated sentence. */
const NAME_SLOT = "\uE000";

/** Below this width a breakpoint shows the mobile icon, as frame labels do. */
const MOBILE_WIDTH = 768;

/** Focus sits nowhere in particular (a click on the canvas leaves it on the body). */
const focusOnCanvas = () =>
  document.activeElement === null || document.activeElement === document.body;

/**
 * Frame modes on the canvas (03 · Frame modes, mock `updateBanner`): Enter on the selected frame
 * (or in edit mode) starts interaction mode, Esc goes back to board mode, and the banner at the top of the canvas
 * says what the active frame is doing. Edit mode takes the page lock while it lasts; when someone
 * else holds it the banner is the read-only indicator and elements can still be selected.
 */
export function FrameModeBar({ project, boardId, selection, modes, enabled }: Props) {
  const t = useT("common");
  const format = useShortcutFormat();
  useFrameModeSync(modes, selection);
  const { frameId, mode, recorder } = useFrameModeState(modes);
  // Another tool taking the pointer ends the mode.
  useEffect(() => {
    if (!enabled) modes.exit();
  }, [enabled, modes]);

  const frameOf = (id: NodeId | undefined) =>
    id === undefined ? null : readFrameNode(project, boardId, id);
  useShortcuts([
    {
      id: "frame.interact",
      combo: "enter",
      group: "edit",
      labelKey: "edit.interact",
      order: 50,
      when: () => {
        const ids = selection.getSnapshot();
        return (
          enabled &&
          modes.getSnapshot().mode !== "interact" &&
          ids.length === 1 &&
          focusOnCanvas() &&
          frameOf(ids[0]) !== null
        );
      },
      run: () => {
        const id = selection.getSnapshot()[0];
        if (id !== undefined) modes.enter(id, "interact");
      },
    },
    {
      id: "frame.exit",
      combo: "escape",
      group: "edit",
      labelKey: "edit.exitFrame",
      order: 51,
      // Interaction mode turns canvas shortcuts off: this one must still fire.
      scope: "global",
      when: () => modes.getSnapshot().mode !== "board",
      run: () => {
        modes.exit();
      },
    },
  ]);

  const pageId =
    useYValue(project.boards.at(boardId)?.y ?? null, () =>
      frameId === null ? undefined : frameOf(frameId)?.pageId,
    ) ?? undefined;
  const pageName =
    useYValue(project.pages.y, () => readPageLabel(project, pageId)?.name) ??
    t("canvas.frame.untitled");
  const sourceDocId = usePageSourceDocId(pageId);
  const settings = useYValue(
    project.meta.y,
    () => readBreakpointSettings(project),
    sameBreakpointSettings,
  );
  const viewport = frameId === null ? undefined : frameOf(frameId)?.viewport;
  const breakpoint =
    settings && viewport
      ? activeBreakpoint({ breakpointId: viewport.breakpointId, width: viewport.width }, settings)
      : null;
  // Viewers select and inspect elements without asking for the lock they could not hold.
  const role = useContext(PageLocksContext)?.role;
  const mayEdit = role === undefined || can(role, "editProject");
  const lock = usePageLock(sourceDocId, mode === "edit" && mayEdit);
  const watched = usePageLockHolder(mode === "edit" && !mayEdit ? sourceDocId : null);
  const lockedBy = lock.lockedBy ?? watched;
  // Cmd/Ctrl+Z undoes page edits, not board ones, while the frame is edited.
  useVisualUndo(sourceDocId, mode === "edit", lock);

  if (frameId === null || mode === "board") return null;
  const exit = () => {
    modes.exit();
  };
  const escapeKey = format("escape");
  // Interaction mode shows the key; edit mode keeps it in the tooltip (mock `updateBanner`).
  const done =
    mode === "edit" ? (
      <Button size="sm" tip={t("canvas.frameMode.doneTip")} kbd={escapeKey} onClick={exit}>
        {t("canvas.frameMode.done")}
      </Button>
    ) : (
      <Button size="sm" variant="ghost" onClick={exit}>
        {t("canvas.frameMode.done")}
        <Kbd>{escapeKey}</Kbd>
      </Button>
    );

  if (mode === "edit" && lockedBy) {
    return (
      <LockBanner holder={lockedBy} objectId={sourceDocId} pageName={pageName}>
        <Button size="sm" variant="ghost" onClick={exit}>
          {t("canvas.frameMode.close")}
        </Button>
      </LockBanner>
    );
  }

  /** The banner sentence with the page name in bold. */
  const sentence = (text: string) => {
    const [before = "", after = ""] = text.split(NAME_SLOT);
    return (
      <span className="lk-banner__text">
        {before}
        <b>{pageName}</b>
        {after}
      </span>
    );
  };
  const name = { name: NAME_SLOT };
  const enterKey = format("enter");
  let content: ReactNode;
  if (recorder) {
    content = (
      <>
        <span className="fm-banner__icon fm-banner__icon--record">
          <Icon name="record" />
        </span>
        <b>{t("recorder.record")}</b>
        {pageName}
        <Button size="sm" variant="ghost" onClick={exit}>
          {t("recorder.discard")}
        </Button>
      </>
    );
  } else if (mode === "interact") {
    content = (
      <>
        <span className="fm-banner__icon fm-banner__icon--interact">
          <Icon name="cursorClick" />
        </span>
        {sentence(t("canvas.frameMode.interacting", name))}
        <Button
          size="sm"
          variant="soft"
          onClick={() => {
            modes.enter(frameId, "edit");
          }}
        >
          <Icon name="design" />
          {t("canvas.frameMode.edit")}
        </Button>
        {done}
      </>
    );
  } else {
    // Without the lock (a viewer, or the lock service unreachable) the page is only inspected.
    const editing = lock.holdsLock || lock.status === "acquiring";
    const text = editing
      ? t("canvas.frameMode.editing", name)
      : t("canvas.frameMode.viewing", name);
    content = (
      <>
        <span
          className="fm-banner__icon"
          role="img"
          aria-label={editing ? t("canvas.frameMode.lockHeld") : t("canvas.frameMode.viewOnly")}
        >
          <Icon name={editing ? "lock" : "eye"} />
        </span>
        {sentence(text)}
        {editing && breakpoint ? (
          <Tooltip
            content={
              breakpoint.base
                ? t("canvas.frameMode.stylesBase")
                : t("canvas.frameMode.stylesMedia", { media: breakpoint.media ?? "" })
            }
          >
            <Badge tone="accent" tabIndex={0}>
              <Icon name={breakpoint.breakpoint.width < MOBILE_WIDTH ? "mobile" : "desktop"} />
              {breakpoint.base
                ? t("canvas.frameMode.baseStyles")
                : t("canvas.frameMode.mediaStyles", { name: breakpoint.breakpoint.name })}
            </Badge>
          </Tooltip>
        ) : null}
        <Button
          size="sm"
          variant="ghost"
          tip={t("canvas.frameMode.interactTip")}
          kbd={enterKey}
          onClick={() => {
            modes.enter(frameId, "interact");
          }}
        >
          <Icon name="cursorClick" />
          {t("canvas.frameMode.interact")}
        </Button>
        {done}
      </>
    );
  }
  return (
    <div className="lk-banner-wrap">
      <div className="lk-banner" role="status" data-mode={mode} data-recorder={recorder}>
        {content}
      </div>
    </div>
  );
}
