import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useShell } from "../shell/shell-context";
import { isEditableTarget, type Shortcut } from "../shortcuts/registry";
import { useShortcuts } from "../shortcuts/useShortcut";
import {
  wheelIntent,
  ZOOM_STEP,
  type BoundsProviders,
  type CameraStore,
  type Insets,
} from "./camera";
import { CameraContext } from "./camera-hooks";
import { CanvasHint } from "./CanvasHint";
import { clientToScreen } from "./coords";
import { ZoomDock, ZOOM_SHORTCUTS } from "./ZoomControls";
import "./canvas.css";

type Props = {
  camera: CameraStore;
  /** The hand tool is active: a plain drag pans. */
  handTool?: boolean;
  /** Bounds for "zoom to fit" and "zoom to selection" (board units). */
  bounds?: BoundsProviders;
  /** Board content, positioned in board coordinates inside the transformed layer. */
  children?: ReactNode;
  /** Screen-space chrome above the board (selection, handles); fills the canvas. */
  overlay?: ReactNode;
};

/** Floating chrome of Focus (top pills, bottom dock) that fitted content must stay clear of. */
const FOCUS_INSETS: Insets = { top: 60, right: 0, bottom: 70, left: 0 };

const INTERACTIVE = "button, a, [role='button'], [role='menuitem'], [role='tab'], [role='radio']";

function view(id: string, combo: string, run: () => void, order: number): Shortcut {
  return { id, combo, group: "view", labelKey: id, order, run };
}

/** Dot grid spacing: 28px at 100%, doubled while it would get denser than 14px. */
function gridStep(zoom: number): number {
  let step = 28 * zoom;
  while (step < 14) step *= 2;
  return step;
}

/**
 * The infinite canvas: one DOM layer moved by a CSS transform (translate + scale), with the dot
 * grid behind it. Camera changes reach the DOM through a store subscription and one rAF write, so
 * wheel and drag never re-render React. Fills the shell's canvas slot.
 */
export function Viewport({ camera, handTool = false, bounds, children, overlay }: Props) {
  const { mode, onCanvasShift } = useShell();
  const rootRef = useRef<HTMLDivElement>(null);
  const layerRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    camera.setBounds(bounds ?? {});
  }, [camera, bounds]);

  // Canvas size and the chrome insets, for fit and for zoom around the center.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const insets = mode === "focus" ? FOCUS_INSETS : undefined;
    const measure = () => {
      camera.setViewport({ width: root.clientWidth, height: root.clientHeight }, insets);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    return () => {
      observer.disconnect();
    };
  }, [camera, mode]);

  // Store to DOM: the layer transform and the grid are written directly, once per frame.
  useLayoutEffect(() => {
    const root = rootRef.current;
    const layer = layerRef.current;
    if (!root || !layer) return;
    const apply = () => {
      const { x, y, zoom } = camera.getSnapshot();
      layer.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
      layer.style.setProperty("--zoom", String(zoom));
      layer.style.setProperty("--inv", String(1 / zoom));
      const step = gridStep(zoom);
      root.style.setProperty("--cv-step", `${step}px`);
      root.style.setProperty("--cv-x", `${x}px`);
      root.style.setProperty("--cv-y", `${y}px`);
    };
    apply();
    let frame = 0;
    const unsubscribe = camera.subscribe(() => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        apply();
      });
    });
    return () => {
      unsubscribe();
      if (frame) cancelAnimationFrame(frame);
    };
  }, [camera]);

  // The canvas moved on screen (Classic/Focus switch): shift the camera so the content stays put.
  useLayoutEffect(
    () =>
      onCanvasShift(({ dx, dy }) => {
        camera.panBy(dx, dy);
      }),
    [camera, onCanvasShift],
  );

  // Wheel, pinch and drag-to-pan.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let space = false;
    let panning: { id: number; x: number; y: number } | null = null;

    const syncCursor = () => {
      root.classList.toggle("is-hand", space || handTool);
    };
    syncCursor();

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const intent = wheelIntent(event);
      if (intent.kind === "pan") {
        camera.panBy(intent.dx, intent.dy);
        return;
      }
      const rect = root.getBoundingClientRect();
      camera.zoomAt(intent.factor, clientToScreen({ x: event.clientX, y: event.clientY }, rect));
    };

    const canPan = (event: PointerEvent) =>
      event.button === 1 || (event.button === 0 && (space || handTool));

    const onPointerDown = (event: PointerEvent) => {
      if (panning || !canPan(event)) return;
      event.preventDefault();
      event.stopPropagation();
      panning = { id: event.pointerId, x: event.clientX, y: event.clientY };
      root.setPointerCapture(event.pointerId);
      root.classList.add("is-panning");
    };
    const onPointerMove = (event: PointerEvent) => {
      if (panning?.id !== event.pointerId) return;
      camera.panBy(event.clientX - panning.x, event.clientY - panning.y);
      panning = { id: event.pointerId, x: event.clientX, y: event.clientY };
    };
    const endPan = (event: PointerEvent) => {
      if (panning?.id !== event.pointerId) return;
      panning = null;
      root.classList.remove("is-panning");
      if (root.hasPointerCapture(event.pointerId)) root.releasePointerCapture(event.pointerId);
    };

    const spaceTarget = (event: KeyboardEvent) => {
      const target = event.composedPath()[0] ?? event.target;
      if (isEditableTarget(target)) return false;
      return !(target instanceof Element && target.closest(INTERACTIVE));
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.code !== "Space" || event.ctrlKey || event.metaKey || event.altKey) return;
      if (!spaceTarget(event)) return;
      event.preventDefault();
      space = true;
      syncCursor();
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.code !== "Space") return;
      space = false;
      syncCursor();
    };
    const onBlur = () => {
      space = false;
      syncCursor();
    };

    root.addEventListener("wheel", onWheel, { passive: false });
    root.addEventListener("pointerdown", onPointerDown, { capture: true });
    root.addEventListener("pointermove", onPointerMove);
    root.addEventListener("pointerup", endPan);
    root.addEventListener("pointercancel", endPan);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      root.removeEventListener("wheel", onWheel);
      root.removeEventListener("pointerdown", onPointerDown, { capture: true });
      root.removeEventListener("pointermove", onPointerMove);
      root.removeEventListener("pointerup", endPan);
      root.removeEventListener("pointercancel", endPan);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [camera, handTool]);

  // View shortcuts, through the shortcut registry (they stay out of text fields).
  useShortcuts([
    view("view.zoomFit", ZOOM_SHORTCUTS.fit, camera.zoomToFit, 10),
    view("view.zoomSelection", ZOOM_SHORTCUTS.selection, camera.zoomToSelection, 11),
    view("view.zoom100", ZOOM_SHORTCUTS.to100, camera.zoomTo100, 12),
    view("view.zoomIn", ZOOM_SHORTCUTS.in, () => camera.zoomBy(ZOOM_STEP), 13),
    view("view.zoomIn", ZOOM_SHORTCUTS.inNumpad, () => camera.zoomBy(ZOOM_STEP), 13),
    view("view.zoomOut", ZOOM_SHORTCUTS.out, () => camera.zoomBy(1 / ZOOM_STEP), 14),
  ]);

  return (
    <CameraContext value={camera}>
      <div ref={rootRef} className="cv" data-tool={handTool ? "hand" : undefined}>
        <div ref={layerRef} className="cv__layer">
          {children}
        </div>
        {overlay}
        <CanvasHint />
        {mode === "classic" ? <ZoomDock camera={camera} /> : null}
      </div>
    </CameraContext>
  );
}
