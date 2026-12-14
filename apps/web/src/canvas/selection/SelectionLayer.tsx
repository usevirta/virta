import {
  setShapeSemantic,
  setWhiteboardFields,
  CONNECTOR_STYLES,
  readConnectorView,
} from "@virta/schema/ops";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useAnnotateAction } from "../../features/wireframe/AnnotateAction";
import { useT } from "../../i18n/hooks";
import { openBoardMenu } from "../../shell/context-menu";
import { useShell } from "../../shell/shell-context";
import { isEditableTarget, type Shortcut } from "../../shortcuts/registry";
import { useShortcuts } from "../../shortcuts/useShortcut";
import { ALIGN_COMMANDS, alignKey, runAlignCommand } from "../align";
import { useCameraStore, useCamera } from "../camera-hooks";
import { pickTarget, selectInside, transformSetOf } from "../containers/group-ops";
import { SECTION_RENAME_EVENT } from "../containers/Section";
import {
  boardToScreen,
  clientToScreen,
  screenToBoard,
  unionRects,
  visibleBoardRect,
  type Camera,
  type Point,
  type Rect,
} from "../coords";
import { useFrameModeState, type FrameModeStore } from "../frame/frame-mode";
import { gridOverlayShortcut } from "../frame/grid-overlay";
import { gesturePreview, NODE_PREVIEW_EVENT } from "../nodes/node-preview";
import { Guides } from "../snap/Guides";
import { snapMove, snapResize, snapTargets, snapThreshold, type SnapGuides } from "../snap/snap";
import {
  connectorRouteIn,
  connectorSlop,
  distanceToRoute,
  type Route,
} from "../whiteboard/connector-routing";
import { ConnectorHandles } from "../whiteboard/ConnectorHandles";
import { QuickConnect } from "../whiteboard/QuickConnect";
import { blockItems } from "../whiteboard/ShapeSemanticMenu";
import {
  indexNodes,
  isTransformable,
  useBoardNodes,
  selectableAt,
  selectableIds,
  subtreeOf,
  type BoardIndex,
  type BoardNode,
} from "./board-nodes";
import { commitGeometry, commitMove } from "./commit";
import { containsPoint, hitTest, marqueeHits, type HitItem } from "./hit-test";
import { Marquee } from "./Marquee";
import {
  angleAround,
  applyResize,
  applyRotation,
  boundsOf,
  resizeFrame,
  selectionFrame,
  snapAngle,
  SHIFT_STEP,
  translateAll,
  type Geometry,
  type GeometryMap,
  type HandleId,
} from "./transform";
import { SelectionOutline, TransformHandles, type ScreenBox } from "./TransformHandles";
import { useBoardMenu, type BoardActions } from "./use-board-menu";
import type { SelectionStore } from "./selection-store";
import type { BoardId, NodeId, ProjectDocAccessor } from "@virta/schema";
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";
import "./selection.css";

/** Cmd or Ctrl held: snapping is off for the move. */
const snapOff = (event: { metaKey: boolean; ctrlKey: boolean }) => event.metaKey || event.ctrlKey;

const ARROWS = [
  ["arrowleft", -1, 0],
  ["arrowright", 1, 0],
  ["arrowup", 0, -1],
  ["arrowdown", 0, 1],
] as const;

/** Arrow keys move the selection by 1 px, by 10 px with Shift. */
function nudgeShortcuts(when: () => boolean, move: (dx: number, dy: number) => void): Shortcut[] {
  return ARROWS.flatMap(([key, dx, dy]) =>
    [false, true].map((big): Shortcut => ({
      id: big ? "edit.nudgeBig" : "edit.nudge",
      combo: big ? `shift+${key}` : key,
      group: "edit",
      labelKey: big ? "edit.nudgeBig" : "edit.nudge",
      order: big ? 61 : 60,
      when,
      run: () => {
        const step = big ? SHIFT_STEP : 1;
        move(dx * step, dy * step);
      },
    })),
  );
}

/** Movement before a press on a node becomes a drag, in pixels. */
const DRAG_THRESHOLD = 3;

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  store: SelectionStore;
  /** Viewers cannot move, resize or rotate; they can still select. */
  readOnly?: boolean;
  /** Off while another tool owns the pointer (hand, creation tools). */
  enabled?: boolean;
  /**
   * Right-click on a node: it is selected first when it was not. Return true when a menu was
   * opened, so the browser's own menu stays closed (`point` is in window coordinates).
   */
  boardActions?: BoardActions;
  onContextMenu?: (target: NodeId, point: Point) => boolean;
  /**
   * Frame modes (03 · Frame modes): a double click on a frame enters edit mode at the element
   * under the pointer, and the active frame takes the pointer (the surface has a hole over it).
   */
  frameModes?: FrameModeStore | null;
  /** Double click on a node: return true when it opened the node's text editor (whiteboard). */
  onEditText?: (target: NodeId) => boolean;
};

type Gesture =
  | {
      kind: "move";
      start: Point;
      client: Point;
      roots: NodeId[];
      set: GeometryMap;
      moved: boolean;
      delta: Point;
      target: NodeId;
      wasSelected: boolean;
      shift: boolean;
      /** Bounds of the moving roots at the start and the rectangles they may snap to. */
      bounds: Rect | null;
      targets: Rect[];
    }
  | {
      kind: "resize";
      start: Point;
      handle: HandleId;
      from: Geometry;
      set: GeometryMap;
      single: boolean;
      targets: Rect[];
    }
  | {
      kind: "rotate";
      center: Point;
      startAngle: number;
      base: number;
      set: GeometryMap;
      single: boolean;
    }
  | { kind: "marquee"; origin: Point; base: readonly NodeId[] };

function screenBox(box: Geometry, camera: Camera): ScreenBox {
  const center = boardToScreen({ x: box.x + box.w / 2, y: box.y + box.h / 2 }, camera);
  return {
    cx: center.x,
    cy: center.y,
    w: box.w * camera.zoom,
    h: box.h * camera.zoom,
    rotation: box.rotation,
  };
}

/** Clip path of the whole surface minus `box`, so pointer events over the box reach what is below. */
function holeClip(box: ScreenBox): string {
  const angle = (box.rotation * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const corners = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
    [-1, -1],
  ].map(([sx = 0, sy = 0]) => {
    const dx = (sx * box.w) / 2;
    const dy = (sy * box.h) / 2;
    return `${box.cx + dx * cos - dy * sin}px ${box.cy + dx * sin + dy * cos}px`;
  });
  return `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${corners.join(", ")}, 0 0)`;
}

/** A board point in the coordinates of a (rotated) box, from its top left corner. */
function localPoint(box: Geometry, point: Point): Point {
  const angle = (-box.rotation * Math.PI) / 180;
  const dx = point.x - (box.x + box.w / 2);
  const dy = point.y - (box.y + box.h / 2);
  return {
    x: dx * Math.cos(angle) - dy * Math.sin(angle) + box.w / 2,
    y: dx * Math.sin(angle) + dy * Math.cos(angle) + box.h / 2,
  };
}

function writeGeometry(element: Element, box: Geometry): void {
  if (!(element instanceof HTMLElement)) {
    // Whiteboard nodes are SVG groups: they draw the preview themselves (whiteboard/SvgLayers).
    element.dispatchEvent(new CustomEvent(NODE_PREVIEW_EVENT, { detail: box }));
    return;
  }
  element.style.left = `${box.x}px`;
  element.style.top = `${box.y}px`;
  element.style.width = `${box.w}px`;
  element.style.height = `${box.h}px`;
  element.style.transform = box.rotation % 360 === 0 ? "" : `rotate(${box.rotation}deg)`;
}

function geometriesOf(index: BoardIndex, ids: Iterable<NodeId>): Map<string, Geometry> {
  const result = new Map<string, Geometry>();
  for (const id of ids) {
    const box = index.byId.get(id)?.box;
    if (box) result.set(id, { x: box.x, y: box.y, w: box.w, h: box.h, rotation: box.rotation });
  }
  return result;
}

/** Frame and section label parts that take pointer events above the surface. */
const LABEL_SELECTOR = ".nd-flabel__main, .fr-badge, .nd-section__chip";
const SECTION_CHIP_SELECTOR = ".nd-section__chip";
const BADGE_SELECTOR = ".fr-badge";

function capture(target: Element, event: ReactPointerEvent): void {
  try {
    target.setPointerCapture(event.pointerId);
  } catch {
    // The pointer is already gone (synthetic or cancelled): the gesture still works without capture.
  }
}

/**
 * Selection of the active board: click, Shift+click, marquee, move, resize, rotate, arrow keys,
 * select all, Esc. It fills the viewport above the node layer and draws the chrome in screen space
 * (constant size at any zoom). While a gesture runs, nodes are moved locally in the DOM and the
 * overlay follows; nothing is written to the document until the pointer is released, in one
 * transaction (one undo step). The outcome is not streamed to collaborators during the drag.
 */
export function SelectionLayer({
  project,
  boardId,
  store,
  readOnly = false,
  enabled = true,
  boardActions,
  onContextMenu,
  frameModes = null,
  onEditText,
}: Props) {
  const menu = useBoardMenu(project, boardId, store, readOnly, onEditText, boardActions);
  const annotate = useAnnotateAction(project, boardId, store, onEditText);
  const camera = useCameraStore();
  const cam = useCamera(camera);
  const { mode, store: shell } = useShell();
  const surfaceRef = useRef<HTMLDivElement>(null);
  const gesture = useRef<Gesture | null>(null);
  const elements = useRef(new Map<string, Element>());
  const [preview, setPreview] = useState<GeometryMap | null>(null);
  const previewRef = useRef<GeometryMap | null>(null);
  const [marquee, setMarquee] = useState<Rect | null>(null);
  const [guides, setGuides] = useState<SnapGuides | null>(null);
  const [hover, setHover] = useState<NodeId | null>(null);
  // The selection surface owns pointer gestures even over a sample tooltip.
  const [sample, setSample] = useState<Element>();
  useEffect(() => {
    if (!sample || !enabled) return;
    sample.dispatchEvent(new Event("sample-enter"));
    return () => {
      sample.dispatchEvent(new Event("sample-leave"));
    };
  }, [sample, enabled]);
  /** The pointer is over an interactive frame badge: the surface lets events through to it. */
  const [through, setThrough] = useState(false);
  const [canvasRevision, setCanvasRevision] = useState(0);

  const t = useT();
  const board = project.boards.at(boardId);
  // Connector routes for hit testing, computed on demand and dropped on any change to the board's
  // nodes (a style, cap or attached node change reroutes without changing any box).
  const routes = useRef(new Map<string, Route | null>());
  const nodesMap = board?.record("nodes")?.y ?? null;
  useEffect(() => {
    routes.current.clear();
    if (!nodesMap) return;
    const drop = () => {
      routes.current.clear();
    };
    nodesMap.observeDeep(drop);
    return () => {
      nodesMap.unobserveDeep(drop);
    };
  }, [nodesMap]);
  const nodes = useBoardNodes(project, boardId);
  const index = useMemo(() => indexNodes(nodes), [nodes]);
  const indexRef = useRef(index);
  const selection = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const frameMode = useFrameModeState(frameModes);
  const activeFrame =
    frameMode.frameId !== null && index.byId.has(frameMode.frameId) ? frameMode.frameId : null;

  // Nodes deleted by a peer or by an undo leave the selection.
  useEffect(() => {
    if (nodes === undefined) return;
    const alive = selection.filter((id) => index.byId.has(id));
    if (alive.length !== selection.length) store.set(alive);
  }, [index, nodes, selection, store]);

  // While the surface lets events through to a badge, leaving the badge gives it back.
  useEffect(() => {
    if (!through) return;
    const root = surfaceRef.current?.closest(".cv") ?? document;
    const onMove = (event: Event) => {
      const target = event.target;
      if (!(target instanceof Element) || !target.closest(BADGE_SELECTOR)) setThrough(false);
    };
    root.addEventListener("pointermove", onMove);
    return () => {
      root.removeEventListener("pointermove", onMove);
    };
  }, [through]);

  const selected = useMemo(() => selection.filter((id) => index.byId.has(id)), [selection, index]);
  const geometryOf = (id: NodeId): Geometry | null => {
    const live = preview?.get(id);
    if (live) return live;
    const box = index.byId.get(id)?.box;
    return box ? { x: box.x, y: box.y, w: box.w, h: box.h, rotation: box.rotation } : null;
  };
  const movable = useMemo(
    () => selected.filter((id) => isTransformable(index, id)),
    [index, selected],
  );
  const movableRef = useRef(movable);
  const selectedRef = useRef(selected);
  useLayoutEffect(() => {
    indexRef.current = index;
    movableRef.current = movable;
    selectedRef.current = selected;
  }, [index, movable, selected]);

  const toBoard = (clientX: number, clientY: number): Point => {
    const rect = surfaceRef.current?.getBoundingClientRect();
    const screen = clientToScreen({ x: clientX, y: clientY }, rect ?? { left: 0, top: 0 });
    return screenToBoard(screen, camera.getSnapshot());
  };
  const toScreen = (clientX: number, clientY: number): Point => {
    const rect = surfaceRef.current?.getBoundingClientRect();
    return clientToScreen({ x: clientX, y: clientY }, rect ?? { left: 0, top: 0 });
  };

  /** The node whose frame label (or label badge) is under the pointer, if any. */
  const labelAt = (clientX: number, clientY: number): NodeId | null => {
    for (const element of document.elementsFromPoint(clientX, clientY)) {
      if (!element.matches(LABEL_SELECTOR)) continue;
      const owner = element.closest<HTMLElement>("[data-node-id]")?.dataset.nodeId;
      const found = owner === undefined ? undefined : indexRef.current.byId.get(owner);
      if (found) return found.id;
    }
    return null;
  };

  /** The node under the pointer: a hit on its box, or on its frame label above it. */
  const nodeAt = (clientX: number, clientY: number): NodeId | null => {
    const ink = document
      .elementsFromPoint(clientX, clientY)
      .find((element) =>
        element.matches(".wb-connector__label > span, .wb-connector__cap, .wb-connector__dot"),
      );
    const owner = ink?.closest<SVGGElement>("[data-node-id]")?.dataset.nodeId;
    const hit = hitTest(hitItems(owner), toBoard(clientX, clientY));
    if (hit === null) return labelAt(clientX, clientY);
    if (indexRef.current.byId.get(hit)?.box.type !== "section") return hit;
    // A section never hides its children: the frame label of one above the section's area wins.
    const label = labelAt(clientX, clientY);
    return label !== null && label !== hit && subtreeOf(indexRef.current, [hit]).has(label)
      ? label
      : hit;
  };

  /**
   * Hit boxes of the nodes. A connector is hit near its line, not anywhere in its box: its route is
   * computed only when the point is near its box, and kept until the board changes. A group has no
   * area of its own: it is hit only on its members, so the gaps between them reach what is below.
   * A section is hit only on its empty area: its children win even when it is stacked above them.
   */
  const hitItems = (inkOwner?: string): HitItem<NodeId>[] => {
    const source = project.boards.at(boardId)?.record("nodes");
    const slop = connectorSlop(camera.getSnapshot().zoom);
    const current = indexRef.current;
    const cache = routes.current;
    const leaves = (id: NodeId): BoardNode[] =>
      (current.children.get(id) ?? []).flatMap((child) => {
        const node = current.byId.get(child);
        if (!node) return [];
        return node.box.type === "group" ? leaves(child) : [node];
      });
    return current.nodes.map((node) => {
      if (node.box.type === "group") {
        const members = leaves(node.id);
        const hit = (point: Point) => members.some((member) => containsPoint(member.box, point));
        return { id: node.id, ...node.box, hit };
      }
      if (node.box.type === "section") {
        const members = [...subtreeOf(current, [node.id])].flatMap((member) => {
          const box = member === node.id ? undefined : current.byId.get(member)?.box;
          return box && box.type !== "group" && box.type !== "connector" ? [box] : [];
        });
        const hit = (point: Point) =>
          containsPoint(node.box, point) && !members.some((box) => containsPoint(box, point));
        return { id: node.id, ...node.box, hit };
      }
      if (node.box.type !== "connector" || !source) return { id: node.id, ...node.box };
      const margin = Math.max(slop, 24);
      const hit = (point: Point) => {
        if (inkOwner === node.id) return true;
        if (!containsPoint(node.box, point, margin)) return false;
        if (!cache.has(node.id)) {
          const connector = source.at(node.id)?.y;
          cache.set(node.id, connector ? connectorRouteIn(source.y, connector) : null);
        }
        const route = cache.get(node.id);
        return (
          route !== null &&
          route !== undefined &&
          distanceToRoute(route, point) <= Math.max(2, slop)
        );
      };
      return { id: node.id, ...node.box, hit };
    });
  };

  const cacheElements = (ids: Iterable<string>) => {
    elements.current.clear();
    const root = surfaceRef.current?.closest(".cv");
    for (const id of ids) {
      const element = root?.querySelector(`[data-node-id="${CSS.escape(id)}"]`);
      if (element) elements.current.set(id, element);
    }
  };

  /** Visible nodes outside the moving set: what a move or resize may snap to. */
  const targetsFor = (moving: ReadonlySet<string>): Rect[] => {
    const surface = surfaceRef.current;
    if (!surface) return [];
    const snapshot = camera.getSnapshot();
    const visible = visibleBoardRect(snapshot, {
      width: surface.clientWidth,
      height: surface.clientHeight,
    });
    return snapTargets(indexRef.current.nodes, moving, visible, snapThreshold(snapshot.zoom));
  };

  const showPreview = (next: GeometryMap) => {
    for (const [id, box] of next) {
      const element = elements.current.get(id);
      if (element) writeGeometry(element, box);
    }
    previewRef.current = next;
    setPreview(next);
    // Drawings that hang off the moving nodes (connector ends) follow them too.
    const current = gesture.current;
    gesturePreview.set(
      current && current.kind !== "marquee" ? { from: current.set, to: next } : null,
    );
  };

  const finish = (original: GeometryMap | null) => {
    if (original) {
      for (const [id, box] of original) {
        const element = elements.current.get(id);
        if (element) writeGeometry(element, box);
      }
    }
    elements.current.clear();
    gesture.current = null;
    previewRef.current = null;
    gesturePreview.set(null);
    setPreview(null);
    setMarquee(null);
    setGuides(null);
  };

  const startFrame = () => {
    const boxes = movableRef.current.flatMap((id) => geometryOf(id) ?? []);
    return selectionFrame(boxes);
  };

  const onSurfacePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!enabled || event.button !== 0 || gesture.current) return;
    const active = document.activeElement;
    if (active instanceof HTMLElement && isEditableTarget(active)) active.blur();
    const point = toBoard(event.clientX, event.clientY);
    const hit = nodeAt(event.clientX, event.clientY);
    const target = hit === null ? null : pickTarget(indexRef.current, hit, store.getSnapshot());
    const surface = event.currentTarget;

    if (target === null) {
      if (!event.shiftKey) store.clear();
      gesture.current = {
        kind: "marquee",
        origin: toScreen(event.clientX, event.clientY),
        base: event.shiftKey ? store.getSnapshot() : [],
      };
      capture(surface, event);
      return;
    }

    setHover(null);
    const wasSelected = store.has(target);
    if (event.shiftKey) {
      store.toggle(target);
      if (!store.has(target)) return;
    } else if (!wasSelected) {
      store.set([target]);
    }
    const roots = store.getSnapshot().filter((id) => isTransformable(indexRef.current, id));
    const set = geometriesOf(indexRef.current, subtreeOf(indexRef.current, roots));
    gesture.current = {
      kind: "move",
      start: point,
      client: { x: event.clientX, y: event.clientY },
      roots: readOnly ? [] : roots,
      set: readOnly ? new Map() : set,
      moved: false,
      delta: { x: 0, y: 0 },
      target,
      wasSelected,
      shift: event.shiftKey,
      bounds: null,
      targets: [],
    };
    capture(surface, event);
  };

  const onSurfaceContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!enabled) return;
    const hit = nodeAt(event.clientX, event.clientY);
    const target = hit === null ? null : pickTarget(indexRef.current, hit, store.getSnapshot());
    const point = { x: event.clientX, y: event.clientY };
    const current = gesture.current;
    if (current?.kind === "move" && !current.moved) finish(null);
    setHover(null);
    if (target === null) {
      menu.canvas(point, toBoard(point.x, point.y));
      event.preventDefault();
      return;
    }
    const annotation = readOnly ? null : annotate(target, store.getSnapshot());
    if (!store.has(target)) store.set([target]);
    if (
      menu.nodeMenu(
        target,
        point,
        annotation,
        () => {
          surfaceRef.current
            ?.closest(".cv")
            ?.querySelector(`[data-node-id="${CSS.escape(target)}"]`)
            ?.dispatchEvent(new CustomEvent(SECTION_RENAME_EVENT));
        },
        () => store.set(indexRef.current.children.get(target) ?? []),
      )
    ) {
      event.preventDefault();
      return;
    }
    const node = board?.record("nodes")?.at(target)?.y;
    if (
      !readOnly &&
      node?.get("type") === "shape" &&
      !node.has("component") &&
      !node.has("screen")
    ) {
      const set = (type: Parameters<typeof setShapeSemantic>[3]) => {
        setShapeSemantic(project, boardId, target, type);
      };
      openBoardMenu(
        [
          {
            label: t("blocks.type"),
            icon: "wireframe",
            items: blockItems(t, node.get("semantic"), set, () => set(null)),
          },
          ...(annotation ? [annotation] : []),
        ],
        point,
      );
      event.preventDefault();
      return;
    }
    if (annotation) {
      openBoardMenu([annotation], point);
      event.preventDefault();
      return;
    }
    if (onContextMenu?.(target, point)) event.preventDefault();
  };

  const onSurfaceDoubleClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (!enabled || event.button !== 0) return;
    // A section title: rename the section in place.
    const chip = document
      .elementsFromPoint(event.clientX, event.clientY)
      .find((element) => element.matches(SECTION_CHIP_SELECTOR));
    const owner = chip?.closest<HTMLElement>("[data-node-id]");
    const section = owner ? indexRef.current.byId.get(owner.dataset.nodeId ?? "") : undefined;
    if (owner && section) {
      store.set([section.id]);
      if (!readOnly) owner.dispatchEvent(new CustomEvent(SECTION_RENAME_EVENT));
      return;
    }
    const hit = nodeAt(event.clientX, event.clientY);
    // Inside a selected group: select the member under the pointer, one level deeper (Figma).
    const inside = hit === null ? null : selectInside(indexRef.current, store.getSnapshot(), hit);
    if (inside !== null) {
      store.set([inside]);
      return;
    }
    const node = hit === null ? undefined : indexRef.current.byId.get(hit);
    if (node && !readOnly && onEditText?.(node.id)) {
      store.set([node.id]);
      return;
    }
    if (!frameModes || node?.box.type !== "frame") return;
    const box = node.box;
    store.set([node.id]);
    frameModes.enter(node.id, "edit", localPoint(box, toBoard(event.clientX, event.clientY)));
  };

  const onResizeStart = (handle: HandleId, event: ReactPointerEvent<HTMLElement>) => {
    const surface = surfaceRef.current;
    const frame = startFrame();
    if (!surface || !frame || readOnly || event.button !== 0) return;
    event.stopPropagation();
    // Resizing a section changes its area only; its children stay as they are.
    const set = geometriesOf(
      indexRef.current,
      transformSetOf(indexRef.current, movableRef.current),
    );
    gesture.current = {
      kind: "resize",
      start: toBoard(event.clientX, event.clientY),
      handle,
      from: frame,
      set,
      single: movableRef.current.length === 1 && set.size === 1,
      targets: targetsFor(new Set(set.keys())),
    };
    cacheElements(set.keys());
    capture(surface, event);
  };

  const onRotateStart = (event: ReactPointerEvent<HTMLElement>) => {
    const surface = surfaceRef.current;
    const frame = startFrame();
    if (!surface || !frame || readOnly || event.button !== 0) return;
    event.stopPropagation();
    const set = geometriesOf(indexRef.current, subtreeOf(indexRef.current, movableRef.current));
    const center = { x: frame.x + frame.w / 2, y: frame.y + frame.h / 2 };
    gesture.current = {
      kind: "rotate",
      center,
      startAngle: angleAround(center, toBoard(event.clientX, event.clientY)),
      base: frame.rotation,
      set,
      single: movableRef.current.length === 1 && set.size === 1,
    };
    cacheElements(set.keys());
    capture(surface, event);
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = gesture.current;
    if (!current) {
      if (!enabled) return;
      const elementsAtPointer = document.elementsFromPoint(event.clientX, event.clientY);
      setThrough(elementsAtPointer.some((el) => el.matches(BADGE_SELECTOR)));
      setSample(elementsAtPointer.find((el) => el.matches(".wb-placeholder[data-sample]")));
      const hit = nodeAt(event.clientX, event.clientY);
      const next = hit === null ? null : pickTarget(indexRef.current, hit, selectedRef.current);
      setHover((previous) => (previous === next ? previous : next));
      return;
    }
    const point = toBoard(event.clientX, event.clientY);
    if (current.kind === "move") {
      if (
        !current.moved &&
        Math.hypot(event.clientX - current.client.x, event.clientY - current.client.y) <
          DRAG_THRESHOLD
      ) {
        return;
      }
      if (current.roots.length === 0) return;
      if (!current.moved) {
        cacheElements(current.set.keys());
        current.bounds = unionRects(
          current.roots.flatMap((id) => current.set.get(id) ?? []).map(boundsOf),
        );
        current.targets = targetsFor(new Set(current.set.keys()));
      }
      current.moved = true;
      let delta = {
        x: Math.round(point.x - current.start.x),
        y: Math.round(point.y - current.start.y),
      };
      let found: SnapGuides | null = null;
      if (current.bounds && !snapOff(event)) {
        const moving = {
          ...current.bounds,
          x: current.bounds.x + delta.x,
          y: current.bounds.y + delta.y,
        };
        const result = snapMove(moving, current.targets, snapThreshold(camera.getSnapshot().zoom));
        delta = { x: delta.x + result.dx, y: delta.y + result.dy };
        found = result;
      }
      current.delta = delta;
      setGuides(found && (found.guides.length > 0 || found.spacing.length > 0) ? found : null);
      showPreview(translateAll(current.set, delta.x, delta.y));
    } else if (current.kind === "resize") {
      let to = resizeFrame(
        current.from,
        current.handle,
        { x: point.x - current.start.x, y: point.y - current.start.y },
        { keepRatio: event.shiftKey, fromCenter: event.altKey },
      );
      let lines: SnapGuides | null = null;
      if (!event.shiftKey && !event.altKey && !snapOff(event)) {
        const snapped = snapResize(
          to,
          current.handle,
          current.targets,
          snapThreshold(camera.getSnapshot().zoom),
        );
        to = snapped.frame;
        if (snapped.guides.length > 0) lines = { guides: snapped.guides, spacing: [] };
      }
      setGuides(lines);
      showPreview(applyResize(current.set, current.from, to, current.single));
    } else if (current.kind === "rotate") {
      let delta = angleAround(current.center, point) - current.startAngle;
      if (event.shiftKey) {
        delta = current.single ? snapAngle(current.base + delta) - current.base : snapAngle(delta);
      }
      setGuides(null);
      showPreview(applyRotation(current.set, current.center, delta));
    } else {
      const here = toScreen(event.clientX, event.clientY);
      const rect = {
        x: Math.min(current.origin.x, here.x),
        y: Math.min(current.origin.y, here.y),
        w: Math.abs(here.x - current.origin.x),
        h: Math.abs(here.y - current.origin.y),
      };
      setMarquee(rect);
      const snapshot = camera.getSnapshot();
      const a = screenToBoard({ x: rect.x, y: rect.y }, snapshot);
      const b = screenToBoard({ x: rect.x + rect.w, y: rect.y + rect.h }, snapshot);
      const hits = marqueeHits(hitItems(), { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y });
      const picked = hits.map((id) => selectableAt(indexRef.current, id));
      store.set([...current.base, ...picked]);
    }
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = gesture.current;
    if (!current) return;
    if (surfaceRef.current?.hasPointerCapture(event.pointerId)) {
      surfaceRef.current.releasePointerCapture(event.pointerId);
    }
    if (current.kind === "move") {
      const { roots, delta, moved, set } = current;
      finish(moved ? set : null);
      if (moved) commitMove(project, boardId, roots, delta.x, delta.y);
      else if (!current.shift && current.wasSelected && store.getSnapshot().length > 1) {
        store.set([current.target]);
      }
    } else if (current.kind === "resize" || current.kind === "rotate") {
      const next = previewRef.current;
      const set = current.set;
      finish(set);
      if (next) commitGeometry(project, boardId, next, set);
    } else {
      finish(null);
    }
  };

  const cancel = () => {
    const current = gesture.current;
    if (!current) return;
    if (current.kind === "marquee") store.set(current.base);
    finish(current.kind === "marquee" ? null : current.set);
  };

  // Esc during a gesture abandons it, before the shared Escape stack and the shortcut registry.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !gesture.current) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    };
    window.addEventListener("keydown", onKeyDown, { capture: true });
    return () => {
      window.removeEventListener("keydown", onKeyDown, { capture: true });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- cancel only reads refs and stable setters
  }, []);

  // Select all, Esc, nudge and align, through the shortcut registry (never in text fields). They
  // are always registered so the help lists them; `when` keeps each one idle until it applies.
  const canEdit = () => enabled && !readOnly;
  const wireId =
    movable.length === 1 &&
    selected.length === 1 &&
    index.byId.get(movable[0]!)?.box.type === "connector"
      ? movable[0]
      : undefined;
  useShortcuts([
    {
      id: "edit.connectorStyle",
      combo: "shift+x",
      group: "edit",
      labelKey: "edit.connectorStyle",
      when: () => canEdit() && !!wireId,
      run: () => {
        if (!wireId) return;
        const node = board?.record("nodes")?.at(wireId)?.y;
        const view = node && readConnectorView(node);
        if (view)
          setWhiteboardFields(project, boardId, wireId, {
            style:
              CONNECTOR_STYLES[
                (CONNECTOR_STYLES.indexOf(view.style) + 1) % CONNECTOR_STYLES.length
              ]!,
          });
      },
    },
    {
      id: "edit.connectorLabel",
      combo: "enter",
      group: "edit",
      labelKey: "edit.connectorLabel",
      when: () => canEdit() && !!wireId,
      run: () => {
        if (wireId) onEditText?.(wireId);
      },
    },
    {
      id: "edit.selectAll",
      combo: "mod+a",
      group: "edit",
      labelKey: "edit.selectAll",
      order: 40,
      when: () => enabled,
      run: () => {
        store.set(selectableIds(index));
      },
    },
    {
      id: "edit.deselect",
      combo: "escape",
      group: "edit",
      labelKey: "edit.deselect",
      order: 41,
      // Esc leaves an active frame first (frame-mode.ts), keeping it selected.
      when: () =>
        enabled &&
        selected.length > 0 &&
        (!frameModes || frameModes.getSnapshot().frameId === null),
      run: () => {
        store.clear();
      },
    },
    gridOverlayShortcut(project, boardId, selected, canEdit),
    ...ALIGN_COMMANDS.map((command): Shortcut => ({
      id: `arrange.${alignKey(command)}`,
      combo: command.combo,
      group: "arrange",
      labelKey: `arrange.${alignKey(command)}`,
      order: ALIGN_COMMANDS.indexOf(command),
      when: () => canEdit() && selected.length > 1,
      run: () => {
        runAlignCommand(project, boardId, selected, command);
      },
    })),
    ...nudgeShortcuts(
      () => canEdit() && selected.length > 0,
      (dx, dy) => {
        commitMove(project, boardId, movable, dx, dy);
      },
    ),
  ]);

  // The selection's screen rectangle drives the Focus inspector card: it follows pan, zoom, move.
  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const observer = new ResizeObserver(() => {
      setCanvasRevision((n) => n + 1);
    });
    observer.observe(surface);
    return () => {
      observer.disconnect();
    };
  }, []);
  const anchorBounds = unionRects(selected.flatMap((id) => geometryOf(id) ?? []).map(boundsOf));
  const lastAnchor = useRef("");
  useLayoutEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    const origin = surface.getBoundingClientRect();
    const anchor = anchorBounds
      ? {
          left: Math.round(origin.left + anchorBounds.x * cam.zoom + cam.x),
          top: Math.round(origin.top + anchorBounds.y * cam.zoom + cam.y),
          width: Math.round(anchorBounds.w * cam.zoom),
          height: Math.round(anchorBounds.h * cam.zoom),
        }
      : null;
    const key = anchor ? `${anchor.left},${anchor.top},${anchor.width},${anchor.height}` : "";
    if (key === lastAnchor.current) return;
    lastAnchor.current = key;
    shell.setInspectorAnchor(anchor);
    // `mode` and `canvasRevision` move the canvas on screen without touching the camera.
  }, [anchorBounds, cam, shell, mode, canvasRevision]);
  useEffect(
    () => () => {
      lastAnchor.current = "";
      shell.setInspectorAnchor(null);
    },
    [shell],
  );

  // Chrome.
  const frameBoard = selectionFrame(movable.flatMap((id) => geometryOf(id) ?? []));
  const multiple = selected.length > 1;
  const single = selected.length === 1 ? selected[0] : undefined;
  const singleMovable = movable.length === 1 && movable[0] === single;
  const sizeBox = singleMovable && frameBoard ? boundsOf(frameBoard) : null;
  const sizeAt = sizeBox
    ? boardToScreen({ x: sizeBox.x + sizeBox.w / 2, y: sizeBox.y + sizeBox.h }, cam)
    : null;
  const isConnector = (id: NodeId | undefined) =>
    id !== undefined && index.byId.get(id)?.box.type === "connector";
  // A connector shows its line and end handles instead of a box (see ConnectorHandles).
  const connector = single !== undefined && isConnector(single) ? single : undefined;
  const connectorMap =
    connector === undefined ? null : (board?.record("nodes")?.at(connector)?.y ?? null);
  const hovered = hover !== null && !store.has(hover) && !isConnector(hover) ? hover : null;
  const hoverMap =
    hover && !store.has(hover) && isConnector(hover) ? board?.record("nodes")?.at(hover)?.y : null;
  const quick =
    hovered && enabled && !readOnly && !connector && !preview && !marquee
      ? index.byId.get(hovered)
      : null;
  const hoverGeometry = hovered ? geometryOf(hovered) : null;
  const showHandles =
    !readOnly &&
    enabled &&
    frameBoard !== null &&
    marquee === null &&
    activeFrame === null &&
    connector === undefined;
  const activeGeometry = activeFrame === null ? null : geometryOf(activeFrame);
  const hole = activeGeometry ? holeClip(screenBox(activeGeometry, cam)) : undefined;

  return (
    <div
      ref={surfaceRef}
      className={through ? "sel sel--through" : "sel"}
      style={hole ? { clipPath: hole } : undefined}
      onPointerDownCapture={() => setSample(undefined)}
      onPointerDown={onSurfacePointerDown}
      onDoubleClick={onSurfaceDoubleClick}
      onContextMenu={onSurfaceContextMenu}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={cancel}
      onPointerLeave={() => {
        setSample(undefined);
        setHover(null);
      }}
    >
      {quick && !quick.locked && (quick.box.type === "shape" || quick.box.type === "sticky") && (
        <QuickConnect
          key={quick.id}
          project={project}
          boardId={boardId}
          node={quick}
          nodes={index.nodes}
          camera={cam}
          toBoard={toBoard}
          select={(id) => {
            setHover(null);
            store.set([id]);
          }}
        />
      )}
      {hover && hoverMap && enabled && (
        <ConnectorHandles
          key={hover}
          project={project}
          boardId={boardId}
          id={hover}
          connector={hoverMap}
          nodes={index.nodes}
          camera={cam}
          toBoard={toBoard}
          editable={false}
          hover
        />
      )}
      {hoverGeometry ? <SelectionOutline hover box={screenBox(hoverGeometry, cam)} /> : null}
      {selected.map((id) => {
        const geometry = geometryOf(id);
        if (!geometry || id === connector) return null;
        return (
          <SelectionOutline
            key={id}
            box={screenBox(geometry, cam)}
            locked={!movable.includes(id)}
            mode={id === activeFrame && frameMode.mode !== "board" ? frameMode.mode : undefined}
          />
        );
      })}
      {multiple && frameBoard ? <SelectionOutline group box={screenBox(frameBoard, cam)} /> : null}
      {showHandles && frameBoard ? (
        <TransformHandles
          box={screenBox(frameBoard, cam)}
          onResizeStart={onResizeStart}
          onRotateStart={onRotateStart}
          // Sections are axis aligned areas and a group has no rotation of its own (mock: no
          // rotate handle).
          rotatable={
            !movable.some((id) => {
              const type = index.byId.get(id)?.box.type;
              return type === "section" || type === "group";
            })
          }
        />
      ) : null}
      {connector !== undefined && connectorMap && marquee === null ? (
        <ConnectorHandles
          project={project}
          boardId={boardId}
          id={connector}
          connector={connectorMap}
          editLabel={onEditText}
          camera={cam}
          nodes={index.nodes}
          toBoard={toBoard}
          editable={!readOnly && enabled && movable.includes(connector)}
        />
      ) : null}
      {sizeBox && sizeAt && activeFrame === null && connector === undefined ? (
        <div className="sel-size" style={{ left: sizeAt.x, top: sizeAt.y + 8 }}>
          {`${Math.round(frameBoard?.w ?? 0)} × ${Math.round(frameBoard?.h ?? 0)}`}
        </div>
      ) : null}
      {guides ? <Guides guides={guides} camera={cam} /> : null}
      {marquee ? <Marquee rect={marquee} /> : null}
    </div>
  );
}
