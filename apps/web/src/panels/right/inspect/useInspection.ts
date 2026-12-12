import { readDeclarations } from "@virta/render/managed-css";
import { BoardId, type NodeId } from "@virta/schema";
import { readBreakpointSettings, sameBreakpointSettings } from "@virta/schema/ops";
import { useCallback, useContext, useMemo, useSyncExternalStore } from "react";
import { FrameModeContext, useFrameModeState } from "../../../canvas/frame/frame-mode";
import {
  readFramePage,
  readFrameProps,
  readPageLabel,
  sameFrameProps,
} from "../../../canvas/frame/frame-props";
import { readNodeBox, sameBox } from "../../../canvas/nodes/node-box";
import { usePageSource } from "../../../collab/usePageSource";
import { useYValue } from "../../../collab/useYValue";
import { activeBreakpoint } from "../../../editor/visual/breakpoint";
import {
  useTailwindState,
  withTailwindDeclarations,
} from "../../../editor/visual/tailwind-declarations";
import { readSourceElement } from "../../../editor/visual/useSelectedElement";
import { useLeftPanel } from "../../left/left-context";
import {
  componentOrigin,
  pickableElements,
  sourceSnippet,
  type ComponentOrigin,
  type PickableElement,
} from "./inspect-model";
import type { ElementInfo } from "@virta/runtime/protocol";

/** The element Inspect shows: what is written for it and how it renders. */
export type InspectedTarget = {
  /** The element's `data-vid`; null for an element created by page script. */
  vid: string | null;
  tag: string;
  /** The runtime's report; null until it answers and while the frame is not live. */
  computed: ElementInfo | null;
  /** The runtime found no element with the vid in the rendered page. */
  missing: boolean;
  /** Managed declarations at the frame's breakpoint; null when `managedCss` does not parse. */
  declarations: Readonly<Record<string, string>> | null;
  /** Markup from the page source; null when the source has no element with the vid. */
  snippet: string | null;
  origin: ComponentOrigin | null;
};

export type Inspection =
  /** No single frame is selected. */
  | { status: "none" }
  | {
      status: "frame";
      frameId: NodeId;
      pageName: string;
      /** The elements of the page source, for the picker. */
      elements: readonly PickableElement[];
      /** Selects an element of the frame (entering edit mode, which viewers enter lock free). */
      pick: (target: PickableElement) => void;
      /** Null until an element is selected in the frame. */
      target: InspectedTarget | null;
    };

const NOBODY = () => () => undefined;
const NO_IDS: readonly never[] = [];
const NO_ELEMENTS: readonly PickableElement[] = [];
const EMPTY: Readonly<Record<string, string>> = {};
/** A picked element has no rect until the frame's rect map places it. */
const NO_RECT = { x: 0, y: 0, width: 0, height: 0 };

const sameRecord = (
  a: Readonly<Record<string, string>> | null,
  b: Readonly<Record<string, string>> | null,
): boolean => {
  if (a === null || b === null) return a === b;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => a[key] === b[key]);
};

const sameElements = (a: readonly PickableElement[], b: readonly PickableElement[]): boolean =>
  a.length === b.length &&
  a.every((e, i) => e.vid === b[i]?.vid && e.tag === b[i]?.tag && e.className === b[i]?.className);

const sameOrigin = (a: ComponentOrigin | null, b: ComponentOrigin | null): boolean =>
  a === b || (a !== null && b !== null && a.tag === b.tag && a.self === b.self);

/**
 * What the Inspect tab shows (04 · Inspect): the selected frame and the element picked in it,
 * read from the page source and the frame's runtime. Read only: it never takes the page lock, so
 * viewers inspect pages too; the page source is only opened for reading.
 */
export function useInspection(): Inspection {
  const panel = useLeftPanel();
  const modes = useContext(FrameModeContext);
  const mode = useFrameModeState(modes);
  const ids = useSyncExternalStore(
    panel?.selection.subscribe ?? NOBODY,
    panel?.selection.getSnapshot ?? (() => NO_IDS),
  );
  const project = panel?.project ?? null;
  const board = BoardId.safeParse(panel?.boardId);
  const editing = mode.mode === "edit" && mode.frameId !== null;
  const selected = ids.length === 1 ? (ids[0] ?? null) : null;
  const candidate = editing ? mode.frameId : selected;
  const node =
    project && board.success && candidate !== null
      ? (project.boards.at(board.data)?.record("nodes")?.at(candidate)?.y ?? null)
      : null;
  const box = useYValue(node, () => (node ? readNodeBox(node) : null), sameBox) ?? null;
  const props = useYValue(node, () => (node ? readFrameProps(node) : null), sameFrameProps) ?? null;
  const frameId = box?.type === "frame" ? candidate : null;
  const pageId = box?.type === "frame" ? (box.pageId ?? null) : null;
  const sourceDocId =
    useYValue(project?.pages.y ?? null, () =>
      project && pageId ? (readFramePage(project, pageId)?.sourceDocId ?? null) : null,
    ) ?? null;
  const pageName =
    useYValue(project?.pages.y ?? null, () =>
      project && pageId ? (readPageLabel(project, pageId)?.name ?? "") : "",
    ) ?? "";
  const settings = useYValue(
    project?.meta.y ?? null,
    () => (project ? readBreakpointSettings(project) : null),
    (a, b) => (a === null || b === null ? a === b : sameBreakpointSettings(a, b)),
  );
  const { source } = usePageSource(frameId === null ? null : sourceDocId);

  const active = editing && mode.frameId === frameId;
  const element = active ? mode.element : null;
  const vid = element?.vid ?? null;
  const breakpointId =
    settings && props
      ? (activeBreakpoint(
          { breakpointId: props.viewport.breakpointId, width: props.viewport.width },
          settings,
        )?.breakpoint.id ?? null)
      : null;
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
  const html = source?.text("html") ?? null;
  // A Tailwind project styles elements with utility classes too: Inspect reads them like the
  // managed declarations (M2-12).
  const tailwind = useTailwindState(project ?? null);
  const classAttr =
    useYValue(html, () =>
      tailwind.imported && html && vid !== null
        ? (readSourceElement(html.toJSON(), vid).written?.attributes.find(
            (attr) => attr.name === "class",
          )?.value ?? "")
        : "",
    ) ?? "";
  const managed = declared === undefined ? EMPTY : declared;
  const declarations = useMemo(
    () =>
      managed === null || classAttr === "" || !settings || breakpointId === null
        ? managed
        : withTailwindDeclarations(managed, classAttr, breakpointId, settings, tailwind.theme),
    [managed, classAttr, settings, breakpointId, tailwind.theme],
  );
  const elements =
    useYValue(html, () => (html ? pickableElements(html.toJSON()) : NO_ELEMENTS), sameElements) ??
    NO_ELEMENTS;
  const snippet =
    useYValue(html, () => (html && vid !== null ? sourceSnippet(html.toJSON(), vid) : null)) ??
    null;
  const origin =
    useYValue(
      html,
      () => (html && vid !== null ? componentOrigin(html.toJSON(), vid) : null),
      sameOrigin,
    ) ?? null;

  const pick = useCallback(
    (target: PickableElement) => {
      if (!modes || frameId === null) return;
      const state = modes.getSnapshot();
      if (state.mode !== "edit" || state.frameId !== frameId) modes.enter(frameId, "edit");
      modes.selectElement(frameId, { vid: target.vid, tag: target.tag, rect: NO_RECT });
    },
    [modes, frameId],
  );

  if (frameId === null) return { status: "none" };
  const inspected = element && mode.inspected?.vid === vid ? mode.inspected : null;
  return {
    status: "frame",
    frameId,
    pageName,
    elements,
    pick,
    target: element
      ? {
          vid,
          tag: element.tag,
          computed: inspected?.info ?? null,
          missing: inspected !== null && inspected.info === null,
          declarations,
          snippet,
          origin,
        }
      : null,
  };
}
