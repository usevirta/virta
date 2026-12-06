import { useT } from "../../i18n/hooks";
import { cx, Icon } from "../../ui";
import { HANDLES, handleDirection, type HandleId } from "./transform";
import type { PointerEvent } from "react";
import "./selection.css";

/** A box on screen: center, size and rotation, in canvas pixels. */
export type ScreenBox = { cx: number; cy: number; w: number; h: number; rotation: number };

function boxStyle(box: ScreenBox) {
  return {
    left: box.cx - box.w / 2,
    top: box.cy - box.h / 2,
    width: box.w,
    height: box.h,
    transform: box.rotation === 0 ? undefined : `rotate(${box.rotation}deg)`,
  };
}

/** Outline of a selected node (solid) or of a multi-selection (dashed), constant 1.5px at any zoom. */
export function SelectionOutline({
  box,
  group = false,
  locked = false,
  hover = false,
  mode,
}: {
  box: ScreenBox;
  group?: boolean;
  locked?: boolean;
  hover?: boolean;
  /** The frame is in interaction or edit mode (03 · Frame modes). */
  mode?: "interact" | "edit" | undefined;
}) {
  const t = useT("common");
  return (
    <div
      className={cx(
        "sel-box",
        group && "sel-box--group",
        locked && "sel-box--locked",
        hover && "sel-box--hover",
        mode && `sel-box--${mode}`,
      )}
      style={boxStyle(box)}
      data-testid="selection-outline"
    >
      {locked ? (
        <span className="sel-lock" role="img" aria-label={t("canvas.selection.locked")}>
          <Icon name="lock" size="sm" />
        </span>
      ) : null}
    </div>
  );
}

/** Resize cursor of a handle once the frame is rotated: the nearest of the four axes. */
export function handleCursor(handle: HandleId, rotation: number): string {
  const { hx, hy } = handleDirection(handle);
  const angle = (Math.atan2(hy, hx) * 180) / Math.PI + rotation;
  const axis = ((Math.round(angle / 45) % 4) + 4) % 4;
  return ["ew-resize", "nwse-resize", "ns-resize", "nesw-resize"][axis] ?? "default";
}

const SMALL_FRAME = 44;

type Props = {
  box: ScreenBox;
  onResizeStart: (handle: HandleId, event: PointerEvent<HTMLElement>) => void;
  onRotateStart: (event: PointerEvent<HTMLElement>) => void;
  /** Off for what never rotates (a section): no rotate handle. */
  rotatable?: boolean;
};

/**
 * The eight resize handles and the rotate handle around the transform frame. Drawn in screen
 * space above the nodes, so they keep their size whatever the zoom.
 */
export function TransformHandles({ box, onResizeStart, onRotateStart, rotatable = true }: Props) {
  const small = box.w < SMALL_FRAME || box.h < SMALL_FRAME;
  return (
    <div className="sel-handles" style={boxStyle(box)} data-testid="transform-handles">
      {HANDLES.filter((handle) => !small || handle.length === 2).map((handle) => {
        const { hx, hy } = handleDirection(handle);
        return (
          <i
            key={handle}
            className={cx("sel-handle", handle.length === 1 && "sel-handle--edge")}
            data-handle={handle}
            style={{
              left: `${(hx + 1) * 50}%`,
              top: `${(hy + 1) * 50}%`,
              cursor: handleCursor(handle, box.rotation),
            }}
            onPointerDown={(event) => {
              onResizeStart(handle, event);
            }}
          />
        );
      })}
      {rotatable ? (
        <i
          className="sel-handle sel-handle--rotate"
          data-handle="rotate"
          onPointerDown={onRotateStart}
        />
      ) : null}
    </div>
  );
}
