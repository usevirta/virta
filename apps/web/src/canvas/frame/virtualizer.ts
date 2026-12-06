import { createContext, useContext, useLayoutEffect, useSyncExternalStore } from "react";
import { visibleBoardRect, type Camera, type Point, type Rect, type Size } from "../coords";
import type { CameraStore } from "../camera";

/** Live iframes at most at once (03 · Rendering); every other frame shows its thumbnail. */
export const MAX_LIVE_FRAMES = 30;
/** Below this zoom every frame is a thumbnail. */
export const LIVE_MIN_ZOOM = 0.25;
/**
 * A live frame stays live until another one beats it by this many screen pixels, and counts as
 * on screen until it is this far outside: small camera moves never swap frames back and forth.
 */
export const HYSTERESIS_PX = 24;

/**
 * What a frame paints on the board: its rect (content overflowing an unclipped frame included)
 * and rotation in degrees around `origin`, the center of the node box (the rect's own center when
 * omitted).
 */
export type FrameBox = Rect & { rotation: number; origin?: Point };

/** Axis-aligned bounds of what the frame paints, rotated around its origin. */
export function paintedBounds({ x, y, w, h, rotation, origin }: FrameBox): Rect {
  if (rotation % 360 === 0) return { x, y, w, h };
  const center = origin ?? { x: x + w / 2, y: y + h / 2 };
  const angle = (rotation * Math.PI) / 180;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const xs: number[] = [];
  const ys: number[] = [];
  for (const [px, py] of [
    [x, y],
    [x + w, y],
    [x, y + h],
    [x + w, y + h],
  ] as const) {
    const dx = px - center.x;
    const dy = py - center.y;
    xs.push(center.x + dx * cos - dy * sin);
    ys.push(center.y + dx * sin + dy * cos);
  }
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return { x: left, y: top, w: Math.max(...xs) - left, h: Math.max(...ys) - top };
}

const inflate = (rect: Rect, by: number): Rect => ({
  x: rect.x - by,
  y: rect.y - by,
  w: rect.w + 2 * by,
  h: rect.h + 2 * by,
});

const intersects = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** On screen: what the frame paints meets the visible board rect (plus `margin`). */
function onScreen(frame: FrameBox, view: Rect, margin: number): boolean {
  const rect = inflate(paintedBounds(frame), margin);
  return intersects(rect, view);
}

/**
 * The frames on screen. One that was visible (`previous`) stays so until it is `HYSTERESIS_PX`
 * outside. A canvas of unknown size counts every frame as on screen.
 */
export function visibleFrames(
  frames: ReadonlyMap<string, FrameBox>,
  camera: Camera,
  size: Size,
  previous: ReadonlySet<string>,
): Set<string> {
  if (size.width <= 0 || size.height <= 0) return new Set(frames.keys());
  const view = visibleBoardRect(camera, size);
  const margin = HYSTERESIS_PX / camera.zoom;
  const visible = new Set<string>();
  for (const [id, frame] of frames) {
    if (onScreen(frame, view, previous.has(id) ? margin : 0)) visible.add(id);
  }
  return visible;
}

/**
 * The frames that get a live iframe: at most `limit` of the frames on screen, none below
 * `LIVE_MIN_ZOOM`; the closest to the viewport center win. Frames off screen are never live (03
 * · Rendering: they are unloaded). `previous` (the current live set) gets the `HYSTERESIS_PX`
 * advantage, both in distance and in how far outside the screen it may drift.
 */
export function prioritizeFrames(
  frames: ReadonlyMap<string, FrameBox>,
  camera: Camera,
  size: Size,
  previous: ReadonlySet<string>,
  limit = MAX_LIVE_FRAMES,
): Set<string> {
  if (camera.zoom < LIVE_MIN_ZOOM || limit <= 0) return new Set();
  const view = visibleBoardRect(camera, size);
  const centerX = view.x + view.w / 2;
  const centerY = view.y + view.h / 2;
  const ranked: { id: string; distance: number }[] = [];
  for (const id of visibleFrames(frames, camera, size, previous)) {
    const frame = frames.get(id);
    if (!frame) continue;
    const live = previous.has(id);
    const distance =
      Math.hypot(frame.x + frame.w / 2 - centerX, frame.y + frame.h / 2 - centerY) * camera.zoom -
      (live ? HYSTERESIS_PX : 0);
    ranked.push({ id, distance });
  }
  ranked.sort((a, b) => a.distance - b.distance || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return new Set(ranked.slice(0, limit).map(({ id }) => id));
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) =>
  a.size === b.size && [...a].every((id) => b.has(id));

export type Virtualizer = {
  /** Follows the camera until the returned function is called. */
  connect: () => () => void;
  /** Adds a frame that wants to be live, with its board rect; returns its removal. */
  register: (id: string, frame: FrameBox) => () => void;
  subscribe: (listener: () => void) => () => void;
  isLive: (id: string) => boolean;
  /** On screen (live or showing its thumbnail). */
  isVisible: (id: string) => boolean;
};

/**
 * Decides which frames of a board are live (03 · Rendering). The live set is recomputed at most
 * once per animation frame, when the camera, the canvas size or the registered frames change.
 */
export function createVirtualizer(
  camera: CameraStore | null,
  limit = MAX_LIVE_FRAMES,
): Virtualizer {
  const frames = new Map<string, FrameBox>();
  const listeners = new Set<() => void>();
  let live: ReadonlySet<string> = new Set();
  let visible: ReadonlySet<string> = new Set();
  let pending = 0;

  const update = () => {
    pending = 0;
    const view = camera?.getSnapshot() ?? { x: 0, y: 0, zoom: 1 };
    const size = camera?.getViewport() ?? { width: 0, height: 0 };
    const nextLive = prioritizeFrames(frames, view, size, live, limit);
    const nextVisible = visibleFrames(frames, view, size, visible);
    if (sameSet(nextLive, live) && sameSet(nextVisible, visible)) return;
    live = nextLive;
    visible = nextVisible;
    for (const listener of [...listeners]) listener();
  };
  const schedule = () => {
    pending ||= requestAnimationFrame(update);
  };

  return {
    connect() {
      const unsubscribe = camera?.subscribe(schedule);
      schedule();
      return () => {
        unsubscribe?.();
        cancelAnimationFrame(pending);
        pending = 0;
      };
    },
    register(id, frame) {
      frames.set(id, frame);
      schedule();
      return () => {
        frames.delete(id);
        schedule();
      };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    isLive: (id) => live.has(id),
    isVisible: (id) => visible.has(id),
  };
}

/** The virtualizer of the board being drawn; without one every frame is live. */
export const VirtualizerContext = createContext<Virtualizer | null>(null);

const NO_SUBSCRIPTION = () => () => undefined;

const ALWAYS = () => true;

/**
 * Whether the frame `id` (board rect and rotation) should show a live iframe, and whether it is on
 * screen at all. Only frames that can render (`wanted`) compete for the live budget. Without a
 * virtualizer every frame that can render is live and every frame is visible.
 */
export function useFrameVirtualization(
  id: string,
  frame: FrameBox,
  wanted: boolean,
): { live: boolean; visible: boolean } {
  const virtualizer = useContext(VirtualizerContext);
  const { x, y, w, h, rotation } = frame;
  const originX = frame.origin?.x ?? x + w / 2;
  const originY = frame.origin?.y ?? y + h / 2;
  useLayoutEffect(
    () =>
      wanted
        ? virtualizer?.register(id, { x, y, w, h, rotation, origin: { x: originX, y: originY } })
        : undefined,
    [virtualizer, id, wanted, x, y, w, h, rotation, originX, originY],
  );
  const subscribe = virtualizer?.subscribe ?? NO_SUBSCRIPTION;
  const readLive = () => (virtualizer ? virtualizer.isLive(id) : wanted);
  const readVisible = virtualizer ? () => virtualizer.isVisible(id) : ALWAYS;
  const live = useSyncExternalStore(subscribe, readLive, readLive);
  const visible = useSyncExternalStore(subscribe, readVisible, readVisible);
  return { live, visible };
}
