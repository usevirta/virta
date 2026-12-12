import { locate } from "@virta/render/html-ops";
import { readComponent, type NodeId, type ProjectDocAccessor } from "@virta/schema";
import { useContext, useEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { FrameModeContext } from "../../canvas/frame/frame-mode";
import { linkedLibrariesStore } from "../../canvas/frame/linked-libraries";
import { usePageSource } from "../../collab/usePageSource";
import { useT } from "../../i18n/hooks";
import { useToast } from "../../ui";
import {
  elementAt,
  endComponentDrag,
  getComponentDrag,
  useComponentDrag,
  type DropElement as Target,
} from "./component-drag";
import { instanceMarkup } from "./insert-instance";
import { useSelectedElement } from "./useSelectedElement";
import type { VidRectMap } from "../../canvas/frame/FrameHost";
import "./drag.css";

type Props = {
  frameId: NodeId;
  project: ProjectDocAccessor;
  sourceDocId: string;
  /** Rects of the page elements in document pixels (kept current in edit mode). */
  rects: VidRectMap | null;
};

/** How long a drop waits for its target to be selected before it is given up. */
const PENDING_MS = 1000;

/**
 * Drop target of a frame in edit mode for a component dragged from the components panel (M5-06),
 * for the lock holder. While a component is dragged it lies over the page (the iframe would take
 * the drag events) and outlines the innermost element under the pointer, found from the rect map
 * on the host (no runtime code). Dropping selects that element and inserts the instance into it
 * (`insertInto`, after it when it cannot take it), then selects the instance.
 */
export function InstanceDropLayer({ frameId, project, sourceDocId, rects }: Props) {
  const t = useT("common");
  const toast = useToast();
  const drag = useComponentDrag();
  const modes = useContext(FrameModeContext);
  const selection = useSelectedElement();
  const { source } = usePageSource(sourceDocId);
  const [over, setOver] = useState<Target | null>(null);
  // A drop waiting for its target to become the selected element; dropped after PENDING_MS, so a
  // selection that never lands there (changed meanwhile, lock lost) never inserts later.
  const pending = useRef<{ vid: string; markup: string; tag: string; at: number } | null>(null);

  // Tags of the elements of the page source, read once per drag: only they can take an instance.
  const dragging = drag !== null;
  const tags = useMemo(() => {
    const map = new Map<string, string>();
    if (!dragging || !source) return map;
    try {
      for (const [vid, element] of locate(source.get("html")).elements)
        map.set(vid, element.tagName);
    } catch {
      return map;
    }
    return map;
  }, [dragging, source]);

  // The dropped component goes in once the target is the selected element.
  useEffect(() => {
    const next = pending.current;
    if (next === null) return;
    if (performance.now() - next.at > PENDING_MS) {
      pending.current = null;
      return;
    }
    if (
      selection.status !== "element" ||
      selection.element.frameId !== frameId ||
      selection.element.vid !== next.vid
    ) {
      return;
    }
    pending.current = null;
    const result = selection.element.apply({ type: "insertInto", markup: next.markup });
    if (result.status === "applied") {
      const created = result.created?.[0];
      if (created !== undefined) selection.element.selectElement({ vid: created, tag: next.tag });
    } else if (result.status === "locked") {
      toast({ message: t("design.apply.locked"), icon: "lock" });
    } else if (result.status === "rejected") {
      toast({ message: t("design.apply.failed"), icon: "warning" });
    }
  });

  if (!dragging) return null;

  const targetAt = (event: DragEvent<HTMLDivElement>): Target | null => {
    const layer = event.currentTarget;
    if (rects === null || layer.offsetWidth === 0) return null;
    const bounds = layer.getBoundingClientRect();
    const scale = bounds.width / layer.offsetWidth;
    const point = {
      x: (event.clientX - bounds.left) / scale,
      y: (event.clientY - bounds.top) / scale,
    };
    return elementAt(rects, tags, point);
  };

  return (
    <div
      className="fm-drop-layer"
      data-testid="instance-drop"
      onDragOver={(event) => {
        const target = targetAt(event);
        if (target === null) {
          setOver(null);
          return;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setOver((current) =>
          current?.vid === target.vid && current.rect === target.rect ? current : target,
        );
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(null);
      }}
      onDrop={(event) => {
        event.preventDefault();
        const target = targetAt(event);
        const payload = getComponentDrag(event.dataTransfer);
        setOver(null);
        endComponentDrag();
        const component = payload?.libraryId
          ? (linkedLibrariesStore(project)
              .getSnapshot()
              .components.find(
                (item) => item.libraryId === payload.libraryId && item.id === payload.componentId,
              ) ?? null)
          : payload
            ? readComponent(project, payload.componentId)
            : null;
        if (target === null || component === null || modes === null) return;
        pending.current = {
          vid: target.vid,
          markup: instanceMarkup(component),
          tag: component.tag,
          at: performance.now(),
        };
        modes.selectElement(frameId, target);
        const dropped = pending.current;
        window.setTimeout(() => {
          if (pending.current === dropped) pending.current = null;
        }, PENDING_MS);
      }}
    >
      {over ? (
        <span
          className="fm-drop-target"
          style={{
            left: over.rect.x,
            top: over.rect.y,
            width: over.rect.width,
            height: over.rect.height,
          }}
        >
          <span className="fm-drop-target__tag">
            {t("left.components.dropHere", { tag: over.tag })}
          </span>
        </span>
      ) : null}
    </div>
  );
}
