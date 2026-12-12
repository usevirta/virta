import { locate, TEXT_ONLY_ELEMENTS, VOID_ELEMENTS } from "@virta/render/html-ops";
import { MANAGED_CLASS_PREFIX, readDeclarations } from "@virta/render/managed-css";
import { BoardId, can, type NodeId, type PageId } from "@virta/schema";
import { readBreakpointSettings, sameBreakpointSettings } from "@virta/schema/ops";
import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import { FrameModeContext, useFrameModeState } from "../../canvas/frame/frame-mode";
import { readFramePage, readFrameProps, sameFrameProps } from "../../canvas/frame/frame-props";
import { readNodeBox, sameBox } from "../../canvas/nodes/node-box";
import { usePageSource } from "../../collab/usePageSource";
import { useYValue } from "../../collab/useYValue";
import { usePageLock, type PageLockState } from "../../locks/usePageLock";
import { useLeftPanel } from "../../panels/left/left-context";
import {
  applyVisualEdit,
  type ApplyResult,
  type Placement,
  type VisualEdit,
  type VisualSource,
} from "./apply";
import { activeBreakpoint, type ActiveBreakpoint } from "./breakpoint";
import { useTailwindState, withTailwindDeclarations } from "./tailwind-declarations";
import type { ResolvedInstance } from "./useInstance";
import type { LocatedElement } from "@virta/render/html-ops";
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
   * computed. In Tailwind mode the element's utility classes for the breakpoint are read on top
   * (see `readTailwindDeclarations`). Null when `managedCss` does not parse (it must be fixed in
   * the code editor first).
   */
  declarations: Readonly<Record<string, string>> | null;
  /**
   * The element as the page `html` writes it (what `text` and `attribute` edits change); null for
   * an element not in the source or a source that does not parse.
   */
  written: WrittenElement | null;
  /**
   * Up to `MAX_ANCESTORS` nearest ancestors carrying a vid in the page source, outermost first
   * (breadcrumbs); empty for an element not in the source or a source that does not parse.
   */
  ancestors: readonly ElementLabel[];
  /**
   * Where the element sits in the page source: its parent's vid (`null`: the body), the vids of
   * its siblings including itself, and its index among them. Null for an element not in the source
   * or a source that does not parse.
   */
  placement: Placement | null;
  /** Selects another element of the frame by vid (breadcrumbs, structure actions); null clears. */
  selectElement: (target: { vid: string; tag: string } | null) => void;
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
  /** `apply` for another element of the same page (the host of the selected instance part). */
  applyTo: (vid: string, edit: VisualEdit) => ApplyResult;
  /**
   * Writes `edit` for `vid` of another source (a component master, see `masterSource`) at this
   * selection's breakpoint and in its style mode; `canWrite` is the caller's lock on that source.
   */
  applyIn: (source: VisualSource, vid: string, edit: VisualEdit, canWrite: boolean) => ApplyResult;
  /**
   * The component instance the element is, or is an expanded element of (`useInstance`); set by
   * the Design tab for its panels, absent elsewhere.
   */
  instance?: ResolvedInstance | null;
};

/** An element as written in the page source. */
export type WrittenElement = {
  /** Attributes in source order, names as written, values unescaped. */
  attributes: readonly { name: string; value: string }[];
  /**
   * The text of an element whose content is only text (no child element or comment, not a void
   * or raw text element such as `img` or `script`); null otherwise, so it is not text-editable.
   */
  text: string | null;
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

/** What the page source says of `vid`: the element as written, its ancestors and placement. */
export type SourceElement = {
  written: WrittenElement | null;
  ancestors: readonly ElementLabel[];
  placement: Placement | null;
};

const NOT_IN_SOURCE: SourceElement = { written: null, ancestors: NO_ANCESTORS, placement: null };

function readWritten(element: LocatedElement): WrittenElement {
  const { node, tagName } = element;
  const attributes = node.attrs.map((attr) => ({
    name: attr.prefix ? `${attr.prefix}:${attr.name}` : attr.name,
    value: attr.value,
  }));
  const textual =
    !VOID_ELEMENTS.has(tagName) &&
    !TEXT_ONLY_ELEMENTS.has(tagName) &&
    node.childNodes.every((child) => child.nodeName === "#text");
  const text = textual
    ? node.childNodes.map((child) => ("value" in child ? child.value : "")).join("")
    : null;
  return { attributes, text };
}

/**
 * The element carrying `vid` as the page source writes it, and its up to `MAX_ANCESTORS`
 * nearest ancestors addressed by a vid, outermost first.
 */
export function readSourceElement(html: string, vid: string): SourceElement {
  let tree: ReturnType<typeof locate>;
  try {
    tree = locate(html);
  } catch {
    return NOT_IN_SOURCE;
  }
  const element = tree.elements.get(vid);
  if (!element) return NOT_IN_SOURCE;
  const siblings =
    element.parent === null ? tree.roots : (tree.elements.get(element.parent)?.children ?? []);
  const placement = tree.duplicates.has(vid)
    ? null
    : { parent: element.parent, siblings, index: siblings.indexOf(vid) };
  const labels: ElementLabel[] = [];
  let parent = element.parent;
  while (parent !== null && labels.length < MAX_ANCESTORS) {
    const ancestor = tree.elements.get(parent);
    if (!ancestor) break;
    const classes = ancestor.node.attrs.find((attr) => attr.name === "class")?.value ?? "";
    const className =
      classes.split(/\s+/).find((name) => name !== "" && !name.startsWith(MANAGED_CLASS_PREFIX)) ??
      null;
    labels.unshift({ vid: parent, tag: ancestor.tagName, className });
    parent = ancestor.parent;
  }
  return {
    written: readWritten(element),
    ancestors: labels.length === 0 ? NO_ANCESTORS : labels,
    placement,
  };
}

const sameWritten = (a: WrittenElement | null, b: WrittenElement | null): boolean =>
  a === null || b === null
    ? a === b
    : a.text === b.text &&
      a.attributes.length === b.attributes.length &&
      a.attributes.every(
        (attr, i) => attr.name === b.attributes[i]?.name && attr.value === b.attributes[i]?.value,
      );

const samePlacement = (a: Placement | null, b: Placement | null): boolean =>
  a === null || b === null
    ? a === b
    : a.parent === b.parent &&
      a.index === b.index &&
      a.siblings.length === b.siblings.length &&
      a.siblings.every((vid, i) => vid === b.siblings[i]);

const sameSourceElement = (a: SourceElement, b: SourceElement): boolean =>
  sameWritten(a.written, b.written) &&
  sameLabels(a.ancestors, b.ancestors) &&
  samePlacement(a.placement, b.placement);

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
 *
 * Under a `SelectedElementProvider` every caller shares the provider's selection, so the page
 * source, lock and doc subscriptions exist once however many panels and overlays read it.
 */
export function useSelectedElement(): VisualSelection {
  const shared = useContext(SelectedElementContext);
  const own = useSelection(shared === null);
  return shared ?? own;
}

const SelectedElementContext = createContext<VisualSelection | null>(null);

/** Computes the visual editor's selection once for everything below it (`useSelectedElement`). */
export function SelectedElementProvider({ children }: { children: ReactNode }) {
  return createElement(SelectedElementContext, { value: useSelection(true) }, children);
}

/** The selection; while not `enabled` it subscribes to nothing but the frame mode store. */
function useSelection(enabled: boolean): VisualSelection {
  const panel = useLeftPanel();
  const modes = useContext(FrameModeContext);
  const mode = useFrameModeState(modes);
  const project = enabled ? (panel?.project ?? null) : null;
  const board = BoardId.safeParse(panel?.boardId);
  const editing = enabled && mode.mode === "edit" && mode.frameId !== null;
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
  const { writeTailwind, theme } = useTailwindState(project ?? null);
  const settings = useYValue(
    project?.meta.y ?? null,
    () => (project ? readBreakpointSettings(project) : null),
    (a, b) => (a === null || b === null ? a === b : sameBreakpointSettings(a, b)),
  );
  // Viewers inspect without asking for a lock they could not hold (the server refuses them).
  const role = panel?.pageOps.role;
  const mayEdit = role === undefined || can(role, "editProject");
  const lock = usePageLock(sourceDocId, editing && mayEdit);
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
  const managedDeclarations = declared === undefined ? EMPTY : declared;

  const html = vid === null ? null : (source?.text("html") ?? null);
  const { written, ancestors, placement } =
    useYValue(
      html,
      () => (html && vid !== null ? readSourceElement(html.toJSON(), vid) : NOT_IN_SOURCE),
      sameSourceElement,
    ) ?? NOT_IN_SOURCE;
  const classAttr = written?.attributes.find((attr) => attr.name === "class")?.value ?? "";
  const declarations = useMemo(() => {
    if (!writeTailwind || managedDeclarations === null || !settings || breakpointId === null) {
      return managedDeclarations;
    }
    return withTailwindDeclarations(managedDeclarations, classAttr, breakpointId, settings, theme);
  }, [writeTailwind, managedDeclarations, settings, breakpointId, classAttr, theme]);
  const selectElement = useCallback(
    (target: { vid: string; tag: string } | null) => {
      if (modes && frameId !== null) {
        modes.selectElement(frameId, target && { ...target, rect: NO_RECT });
      }
    },
    [modes, frameId],
  );

  // An element that leaves the page source (an undone insert, duplicate or wrap, a peer's delete)
  // is no longer selected: it was seen in the source, then it is gone.
  const seen = useRef<string | null>(null);
  const present = written !== null;
  useEffect(() => {
    if (vid === null || present) {
      seen.current = vid;
      return;
    }
    if (seen.current === vid) {
      seen.current = null;
      selectElement(null);
    }
  }, [vid, present, selectElement]);

  const { canWrite, canWriteNow } = lock;
  const applyIn = useCallback(
    (into: VisualSource, at: string, edit: VisualEdit, writable: boolean): ApplyResult => {
      if (!settings || breakpointId === null) return { status: "locked" };
      return applyVisualEdit(
        {
          source: into,
          vid: at,
          breakpointId,
          breakpoints: settings,
          canWrite: writable,
          writeTailwind,
          tailwindTheme: theme,
        },
        edit,
      );
    },
    [settings, breakpointId, writeTailwind, theme],
  );
  const applyTo = useCallback(
    (at: string, edit: VisualEdit): ApplyResult =>
      source ? applyIn(source, at, edit, canWriteNow()) : { status: "locked" },
    [source, applyIn, canWriteNow],
  );
  const apply = useCallback(
    (edit: VisualEdit): ApplyResult => (vid === null ? { status: "locked" } : applyTo(vid, edit)),
    [vid, applyTo],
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
      written,
      ancestors,
      placement,
      selectElement,
      breakpoint,
      lock,
      editable: vid !== null && canWrite && source !== null && breakpoint !== null,
      apply,
      applyTo,
      applyIn,
    },
  };
}
