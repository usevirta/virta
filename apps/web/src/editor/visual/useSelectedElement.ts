import { locate } from "@virta/render/html-ops";
import { MANAGED_CLASS_PREFIX, readDeclarations } from "@virta/render/managed-css";
import { BoardId, type NodeId, type PageId } from "@virta/schema";
import { readBreakpointSettings, sameBreakpointSettings } from "@virta/schema/ops";
import { useCallback, useContext } from "react";
import { FrameModeContext, useFrameModeState } from "../../canvas/frame/frame-mode";
import { readFramePage, readFrameProps, sameFrameProps } from "../../canvas/frame/frame-props";
import { readNodeBox, sameBox } from "../../canvas/nodes/node-box";
import { usePageSource } from "../../collab/usePageSource";
import { useYValue } from "../../collab/useYValue";
import { usePageLock, type PageLockState } from "../../locks/usePageLock";
import { useLeftPanel } from "../../panels/left/left-context";
import { applyVisualEdit, type ApplyResult, type VisualEdit } from "./apply";
import { activeBreakpoint, type ActiveBreakpoint } from "./breakpoint";
import type { ElementInfo } from "@virta/runtime/protocol";

/**
 * The element selected in a frame in edit mode, as the Design tab panels see it: what is written
 * for it (`declarations`), how it renders (`computed`), where edits go (`breakpoint`) and the
 * write path (`apply`). Everything here is kept current: a peer's edit, a sheet swap or a layout
 * change re-renders the panels with the new values.
 */
export type VisualElement = {
  frameId: NodeId;
  pageId: PageId;
  /** The page source document (`usePageSource`). */
  sourceDocId: string;
  /** The element's `data-vid`; null for an element created by page script, which is read-only. */
  vid: string | null;
  /** Lowercase tag name. */
  tag: string;
  /**
   * The rendered element from the frame's runtime (`getElementInfo`): computed values of
   * `INSPECTED_PROPERTIES` in `computed.styles`, attributes, text, `textOnly` and the parent's
   * layout. Null until the runtime answered, and while the frame is not live (scrolled far off
   * screen, unloaded).
   *
   * It comes from the page's own code, which can make it say anything (size-capped, never for
   * another vid): show it, never write it back. Panels write only what the user entered.
   */
  computed: ElementInfo | null;
  /** The runtime found no element with the vid in the rendered page (removed, or not rendered). */
  missing: boolean;
  /**
   * Declarations written in `managedCss` for the element at the active breakpoint (property →
   * value, as `readDeclarations` returns them): what the panels show as set, as opposed to
   * computed. Null when `managedCss` does not parse (it must be fixed in the code editor first).
   */
  declarations: Readonly<Record<string, string>> | null;
  /**
   * Up to `MAX_ANCESTORS` nearest ancestors carrying a vid in the page source, outermost first
   * (breadcrumbs); empty for an element not in the source or a source that does not parse.
   */
  ancestors: readonly ElementLabel[];
  /** Selects another element of the frame by vid (breadcrumbs, structure actions). */
  selectElement: (target: { vid: string; tag: string }) => void;
  /** Where style edits go; null only in a project without breakpoints. */
  breakpoint: ActiveBreakpoint | null;
  /** The page lock: `canWrite` gates every edit, `lockedBy` names who else holds it. */
  lock: PageLockState;
  /** The panels may write: the element is in the source and the lock is held. */
  editable: boolean;
  /**
   * Writes a panel edit for this element (see `applyVisualEdit`); never throws on bad input. The
   * lock is checked when it is called, not when the panel rendered.
   */
  apply: (edit: VisualEdit) => ApplyResult;
};

/** An element of the page source: tag and first class that is not the managed one. */
export type ElementLabel = { vid: string; tag: string; className: string | null };

/** How many ancestors the breadcrumbs show. */
export const MAX_ANCESTORS = 3;

/** An element picked by vid has no rect until the frame's rect map places it. */
const NO_RECT = { x: 0, y: 0, width: 0, height: 0 };

const NO_ANCESTORS: readonly ElementLabel[] = [];

const sameLabels = (a: readonly ElementLabel[], b: readonly ElementLabel[]): boolean =>
  a.length === b.length &&
  a.every(
    (label, i) =>
      label.vid === b[i]?.vid && label.tag === b[i]?.tag && label.className === b[i]?.className,
  );

/** The nearest ancestors of `vid` addressed by a vid, outermost first. */
export function readAncestors(html: string, vid: string): readonly ElementLabel[] {
  let tree: ReturnType<typeof locate>;
  try {
    tree = locate(html);
  } catch {
    return NO_ANCESTORS;
  }
  const labels: ElementLabel[] = [];
  let parent = tree.elements.get(vid)?.parent ?? null;
  while (parent !== null && labels.length < MAX_ANCESTORS) {
    const element = tree.elements.get(parent);
    if (!element) break;
    const classes = element.node.attrs.find((attr) => attr.name === "class")?.value ?? "";
    const className =
      classes.split(/\s+/).find((name) => name !== "" && !name.startsWith(MANAGED_CLASS_PREFIX)) ??
      null;
    labels.unshift({ vid: parent, tag: element.tagName, className });
    parent = element.parent;
  }
  return labels.length === 0 ? NO_ANCESTORS : labels;
}

/** What the Design tab shows for the active frame in edit mode. */
export type VisualSelection =
  /** No frame in edit mode. */
  | { status: "none" }
  /** A frame is in edit mode, no element is selected yet. */
  | { status: "pick"; frameId: NodeId }
  | { status: "element"; element: VisualElement };

const NONE: VisualSelection = { status: "none" };
const EMPTY: Readonly<Record<string, string>> = {};

const sameRecord = (
  a: Readonly<Record<string, string>> | null,
  b: Readonly<Record<string, string>> | null,
): boolean => {
  if (a === null || b === null) return a === b;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
};

/**
 * The selection of the visual editor (04 · Visual editor): the element picked in the frame in
 * edit mode, with its source, lock and active breakpoint. Holding it keeps the page lock acquired
 * (as edit mode does) and the page source open.
 */
export function useSelectedElement(): VisualSelection {
  const panel = useLeftPanel();
  const modes = useContext(FrameModeContext);
  const mode = useFrameModeState(modes);
  const project = panel?.project ?? null;
  const board = BoardId.safeParse(panel?.boardId);
  const editing = mode.mode === "edit" && mode.frameId !== null;
  const frameId = editing ? mode.frameId : null;
  const node =
    project && board.success && frameId !== null
      ? (project.boards.at(board.data)?.record("nodes")?.at(frameId)?.y ?? null)
      : null;
  const box = useYValue(node, () => (node ? readNodeBox(node) : null), sameBox) ?? null;
  const props = useYValue(node, () => (node ? readFrameProps(node) : null), sameFrameProps) ?? null;
  const pageId = box?.type === "frame" ? (box.pageId ?? null) : null;
  const sourceDocId =
    useYValue(project?.pages.y ?? null, () =>
      project && pageId ? (readFramePage(project, pageId)?.sourceDocId ?? null) : null,
    ) ?? null;
  const settings = useYValue(
    project?.meta.y ?? null,
    () => (project ? readBreakpointSettings(project) : null),
    (a, b) => (a === null || b === null ? a === b : sameBreakpointSettings(a, b)),
  );
  const lock = usePageLock(sourceDocId, editing);
  const { source } = usePageSource(sourceDocId);

  const vid = mode.element?.vid ?? null;
  const breakpoint =
    settings && props
      ? activeBreakpoint(
          { breakpointId: props.viewport.breakpointId, width: props.viewport.width },
          settings,
        )
      : null;
  const breakpointId = breakpoint?.breakpoint.id ?? null;
  const managedCss = source?.text("managedCss") ?? null;
  const declared = useYValue(
    managedCss,
    (): Readonly<Record<string, string>> | null => {
      if (!managedCss || !settings || vid === null || breakpointId === null) return EMPTY;
      try {
        return readDeclarations(managedCss.toJSON(), vid, breakpointId, settings);
      } catch {
        return null;
      }
    },
    sameRecord,
  );
  const declarations = declared === undefined ? EMPTY : declared;

  const html = vid === null ? null : (source?.text("html") ?? null);
  const ancestors =
    useYValue(
      html,
      () => (html && vid !== null ? readAncestors(html.toJSON(), vid) : NO_ANCESTORS),
      sameLabels,
    ) ?? NO_ANCESTORS;
  const selectElement = useCallback(
    (target: { vid: string; tag: string }) => {
      if (modes && frameId !== null) modes.selectElement(frameId, { ...target, rect: NO_RECT });
    },
    [modes, frameId],
  );

  const { canWrite, canWriteNow } = lock;
  const apply = useCallback(
    (edit: VisualEdit): ApplyResult => {
      if (!source || !settings || vid === null || breakpointId === null) {
        return { status: "locked" };
      }
      return applyVisualEdit(
        { source, vid, breakpointId, breakpoints: settings, canWrite: canWriteNow() },
        edit,
      );
    },
    [source, settings, vid, breakpointId, canWriteNow],
  );

  if (!editing || frameId === null) return NONE;
  if (!mode.element || pageId === null || sourceDocId === null) return { status: "pick", frameId };
  const inspected = mode.inspected?.vid === vid ? mode.inspected : null;
  return {
    status: "element",
    element: {
      frameId,
      pageId,
      sourceDocId,
      vid,
      tag: mode.element.tag,
      computed: inspected?.info ?? null,
      missing: inspected !== null && inspected.info === null,
      declarations,
      ancestors,
      selectElement,
      breakpoint,
      lock,
      editable: vid !== null && canWrite && source !== null && breakpoint !== null,
      apply,
    },
  };
}
