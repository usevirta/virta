import type { Camera, Point, Rect, Size } from "./coords";

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 4;
/** One step of the zoom buttons and of Mod +/-. */
export const ZOOM_STEP = 1.25;
/** Board shown by "zoom to fit" when the board has no content yet. */
export const EMPTY_BOARD: Rect = { x: 0, y: 0, w: 1000, h: 800 };
const FIT_PADDING = 48;
const SELECTION_PADDING = 72;
const ANIMATION_MS = 200;

export type Insets = { top: number; right: number; bottom: number; left: number };
export const NO_INSETS: Insets = { top: 0, right: 0, bottom: 0, left: 0 };

export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/** Camera with the given zoom that keeps the board point under `anchor` where it is on screen. */
export function zoomAtCamera(camera: Camera, zoom: number, anchor: Point): Camera {
  const next = clampZoom(zoom);
  const ratio = next / camera.zoom;
  return {
    x: anchor.x - (anchor.x - camera.x) * ratio,
    y: anchor.y - (anchor.y - camera.y) * ratio,
    zoom: next,
  };
}

export function panCamera(camera: Camera, dx: number, dy: number): Camera {
  return { ...camera, x: camera.x + dx, y: camera.y + dy };
}

/**
 * Camera that shows `bounds` entirely, centered in the viewport minus the insets (the floating
 * chrome of Focus). The zoom never goes above `maxZoom`, so a small selection is not blown up.
 */
export function fitCamera(
  bounds: Rect,
  size: Size,
  options: { padding?: number; maxZoom?: number; insets?: Insets } = {},
): Camera {
  const { padding = FIT_PADDING, maxZoom = 1, insets = NO_INSETS } = options;
  const width = Math.max(1, size.width - insets.left - insets.right - padding * 2);
  const height = Math.max(1, size.height - insets.top - insets.bottom - padding * 2);
  const zoom = Math.min(
    clampZoom(Math.min(width / Math.max(1, bounds.w), height / Math.max(1, bounds.h))),
    maxZoom,
  );
  const centerX = insets.left + (size.width - insets.left - insets.right) / 2;
  const centerY = insets.top + (size.height - insets.top - insets.bottom) / 2;
  return {
    x: centerX - (bounds.x + bounds.w / 2) * zoom,
    y: centerY - (bounds.y + bounds.h / 2) * zoom,
    zoom,
  };
}

/** Zoom factor of one wheel event. Pinch gestures arrive as small ctrl+wheel deltas. */
export function wheelZoomFactor(deltaY: number, deltaMode: number, pinch: boolean): number {
  const dy = deltaMode === 1 ? deltaY * 16 : deltaY;
  const factor = Math.exp(-dy * (pinch ? 0.01 : 0.0015));
  return Math.min(1.15, Math.max(1 / 1.15, factor));
}

export type WheelIntent =
  { kind: "zoom"; factor: number } | { kind: "pan"; dx: number; dy: number };

/**
 * Ctrl or Cmd with the wheel zooms (a trackpad pinch is a ctrl+wheel). Plain wheel and two-finger
 * scroll pan; Shift turns a vertical wheel into a horizontal pan.
 */
export function wheelIntent(
  event: Pick<WheelEvent, "deltaX" | "deltaY" | "deltaMode" | "ctrlKey" | "metaKey" | "shiftKey">,
): WheelIntent {
  if (event.ctrlKey || event.metaKey) {
    const pinch = event.ctrlKey && !event.metaKey && event.deltaMode === 0;
    return { kind: "zoom", factor: wheelZoomFactor(event.deltaY, event.deltaMode, pinch) };
  }
  const unit = event.deltaMode === 1 ? 16 : 1;
  const dx = event.deltaX * unit;
  const dy = event.deltaY * unit;
  if (event.shiftKey && dx === 0) return { kind: "pan", dx: -dy, dy: 0 };
  return { kind: "pan", dx: -dx, dy: -dy };
}

export type BoundsProviders = {
  /** Bounds of everything on the board, or null when it is empty. */
  content?: (() => Rect | null) | undefined;
  /** Bounds of the current selection, or null when nothing is selected. */
  selection?: (() => Rect | null) | undefined;
};

/**
 * Camera store, local to the editor (never in Yjs). Other layers (selection overlay, snapping,
 * inspector anchor) read it with `subscribe` / `getSnapshot`, which fit `useSyncExternalStore`.
 * The snapshot is replaced on every change, so a reference comparison detects movement.
 */
export type CameraStore = {
  getSnapshot: () => Camera;
  subscribe: (listener: () => void) => () => void;
  /**
   * Canvas size and the insets the content should stay clear of; reported by the viewport. A new
   * size notifies listeners (what is visible changed) without replacing the snapshot.
   */
  setViewport: (size: Size, insets?: Insets) => void;
  getViewport: () => Size;
  setBounds: (providers: BoundsProviders) => void;
  /** Replaces the camera (zoom clamped) and stops any running animation. */
  setCamera: (camera: Camera) => void;
  panBy: (dx: number, dy: number) => void;
  /** Immediate zoom by a factor around a canvas-relative point (wheel, pinch). */
  zoomAt: (factor: number, anchor: Point) => void;
  /** Animated zoom to an absolute value; around the viewport center unless an anchor is given. */
  zoomTo: (zoom: number, anchor?: Point) => void;
  zoomBy: (factor: number) => void;
  zoomToFit: () => void;
  zoomToSelection: () => void;
  zoomTo100: () => void;
};

type Animation = { from: Camera; to: Camera; anchor: Point | null; start: number };

function prefersReducedMotion(): boolean {
  return typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
}

const easeOut = (t: number) => 1 - (1 - t) ** 3;

export function createCameraStore(initial: Camera = { x: 0, y: 0, zoom: 1 }): CameraStore {
  let camera: Camera = { ...initial, zoom: clampZoom(initial.zoom) };
  let size: Size = { width: 0, height: 0 };
  let insets: Insets = NO_INSETS;
  let providers: BoundsProviders = {};
  let animation: Animation | null = null;
  let frame = 0;
  const listeners = new Set<() => void>();

  const emit = (next: Camera) => {
    if (next.x === camera.x && next.y === camera.y && next.zoom === camera.zoom) return;
    camera = next;
    for (const listener of [...listeners]) listener();
  };

  const stop = () => {
    animation = null;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
  };

  const tick = (now: number) => {
    frame = 0;
    if (!animation) return;
    const { from, to, anchor, start } = animation;
    const t = Math.min(1, (now - start) / ANIMATION_MS);
    const e = easeOut(t);
    const zoom = from.zoom + (to.zoom - from.zoom) * e;
    const next = anchor
      ? zoomAtCamera(from, zoom, anchor)
      : { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e, zoom };
    if (t >= 1) animation = null;
    emit(t >= 1 ? to : next);
    if (animation) frame = requestAnimationFrame(tick);
  };

  const animateTo = (to: Camera, anchor: Point | null) => {
    stop();
    const target = { ...to, zoom: clampZoom(to.zoom) };
    if (typeof requestAnimationFrame !== "function" || prefersReducedMotion()) {
      emit(target);
      return;
    }
    animation = { from: camera, to: target, anchor, start: performance.now() };
    frame = requestAnimationFrame(tick);
  };

  const center = (): Point => ({ x: size.width / 2, y: size.height / 2 });

  const fitTo = (bounds: Rect | null, padding: number) => {
    animateTo(fitCamera(bounds ?? EMPTY_BOARD, size, { padding, insets }), null);
  };

  const zoomTo = (zoom: number, anchor: Point = center()) => {
    const target = zoomAtCamera(camera, zoom, anchor);
    animateTo(target, anchor);
  };

  return {
    getSnapshot: () => camera,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setViewport(next, nextInsets = NO_INSETS) {
      const resized = size.width !== next.width || size.height !== next.height;
      size = next;
      insets = nextInsets;
      if (resized) for (const listener of [...listeners]) listener();
    },
    getViewport: () => size,
    setBounds(next) {
      providers = next;
    },
    setCamera(next) {
      stop();
      emit({ ...next, zoom: clampZoom(next.zoom) });
    },
    panBy(dx, dy) {
      stop();
      emit(panCamera(camera, dx, dy));
    },
    zoomAt(factor, anchor) {
      stop();
      emit(zoomAtCamera(camera, camera.zoom * factor, anchor));
    },
    zoomTo,
    zoomBy: (factor) => {
      zoomTo((animation?.to.zoom ?? camera.zoom) * factor);
    },
    zoomToFit: () => {
      fitTo(providers.content?.() ?? null, FIT_PADDING);
    },
    zoomToSelection: () => {
      const selection = providers.selection?.() ?? null;
      if (selection) fitTo(selection, SELECTION_PADDING);
      else fitTo(providers.content?.() ?? null, FIT_PADDING);
    },
    zoomTo100: () => {
      zoomTo(1);
    },
  };
}
