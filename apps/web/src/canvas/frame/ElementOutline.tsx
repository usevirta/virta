import { useT } from "../../i18n/hooks";
import { cx, Icon } from "../../ui";
import type { SelectedElement, VidRectMap } from "./FrameHost";
import type { VidRect } from "@virta/runtime/protocol";
import type { ReactNode } from "react";
import "./frame-mode.css";

type Props = {
  element: SelectedElement;
  /** The frame's current rect map; null until the runtime sent one. */
  rects: VidRectMap | null;
  /** Without the page lock the selection is for inspection only. */
  readOnly: boolean;
  /** Controls shown in the tag, after the tag name (the drag handle). */
  children?: ReactNode;
};

/** Above this many document pixels from the top the tag fits above the element. */
const TAG_ROOM = 24;

const distance = (a: VidRect, b: VidRect) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

/**
 * Where the selected element is now: its rect in the rect map (the one nearest to where it was
 * clicked, when page code cloned it), or the clicked rect for an element without a vid. Null when
 * the element left the document.
 */
export function selectedRect(element: SelectedElement, rects: VidRectMap | null): VidRect | null {
  if (element.vid === null) return element.rect;
  // An element picked from the code has no rect of its own: it waits for the rect map.
  if (rects === null)
    return element.rect.width > 0 || element.rect.height > 0 ? element.rect : null;
  const candidates = rects[element.vid] ?? [];
  let best: VidRect | null = null;
  for (const rect of candidates) {
    if (best === null || distance(rect, element.rect) < distance(best, element.rect)) best = rect;
  }
  return best;
}

/**
 * Outline of the element selected in edit mode, drawn in the frame body from the rect map (frame
 * document pixels, which are board units here), with its tag above it (inside it at the top of the
 * page, where the frame would cut it). An element that is not in
 * the page source says so: it was created by page script and cannot be edited.
 */
export function ElementOutline({ element, rects, readOnly, children }: Props) {
  const t = useT("common");
  const rect = selectedRect(element, rects);
  if (!rect) return null;
  const missing = element.vid === null;
  return (
    <div
      className={cx(
        "fm-el",
        readOnly && "fm-el--readonly",
        missing && "fm-el--missing",
        rect.y < TAG_ROOM && "fm-el--top",
      )}
      style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
      data-testid="element-outline"
      data-element-vid={element.vid ?? undefined}
    >
      <span className="fm-el__tag">
        {missing ? <Icon name="warning" size="sm" /> : null}
        {missing ? t("canvas.frameMode.notInSource", { tag: element.tag }) : element.tag}
        {children}
      </span>
    </div>
  );
}
