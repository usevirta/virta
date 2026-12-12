import { ComponentId, LibraryId } from "@virta/schema";
import { useSyncExternalStore } from "react";
import { z } from "zod";
import type { VidRectMap } from "../../canvas/frame/FrameHost";
import type { VidRect } from "@virta/runtime/protocol";

/*
 * A component dragged from the components panel into a frame in edit mode (M5-06). The payload
 * travels in the drag data; while a drag is under way the frames in edit mode lay a drop layer
 * over their page (the iframe would take the drag events otherwise), so the drag is also kept
 * here for them to see.
 */

/** Custom MIME type of a component dragged from the components panel. */
export const COMPONENT_DRAG_TYPE = "application/x-virta-component";

export const ComponentDragPayload = z.object({
  componentId: ComponentId,
  libraryId: LibraryId.optional(),
  projectId: z.string().min(1),
});
export type ComponentDragPayload = z.infer<typeof ComponentDragPayload>;

let current: ComponentDragPayload | null = null;
const listeners = new Set<() => void>();

function set(next: ComponentDragPayload | null) {
  if (current === next) return;
  current = next;
  for (const listener of listeners) listener();
}

/** Starts a component drag: the payload goes in the drag data and is kept until it ends. */
export function startComponentDrag(
  transfer: Pick<DataTransfer, "setData">,
  payload: ComponentDragPayload,
): void {
  transfer.setData(COMPONENT_DRAG_TYPE, JSON.stringify(ComponentDragPayload.parse(payload)));
  set(payload);
}

/** The drag ended (dropped anywhere or cancelled). */
export function endComponentDrag(): void {
  set(null);
}

/** The payload of a drop, or null when it is not a component (drops come from anywhere). */
export function getComponentDrag(
  transfer: Pick<DataTransfer, "getData">,
): ComponentDragPayload | null {
  try {
    const parsed = ComponentDragPayload.safeParse(
      JSON.parse(transfer.getData(COMPONENT_DRAG_TYPE)),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const snapshot = () => current;

/** The component being dragged from the panel, null when none. */
export function useComponentDrag(): ComponentDragPayload | null {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

/** A page element a component can be dropped into. */
export type DropElement = { vid: string; tag: string; rect: VidRect };

/**
 * The innermost page element under `point` (document pixels): the smallest rect holding it among
 * the elements of the page source (`tags`, by vid); null when none.
 */
export function elementAt(
  rects: VidRectMap,
  tags: ReadonlyMap<string, string>,
  point: { x: number; y: number },
): DropElement | null {
  let best: DropElement | null = null;
  let bestArea = Infinity;
  for (const [vid, list] of Object.entries(rects)) {
    const tag = tags.get(vid);
    if (tag === undefined) continue;
    for (const rect of list) {
      const inside =
        point.x >= rect.x &&
        point.x <= rect.x + rect.width &&
        point.y >= rect.y &&
        point.y <= rect.y + rect.height;
      const area = rect.width * rect.height;
      if (inside && area < bestArea) {
        best = { vid, tag, rect };
        bestArea = area;
      }
    }
  }
  return best;
}
