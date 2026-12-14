import { readZOrder } from "@virta/schema/ops";
import { memo, useContext, useLayoutEffect, useMemo } from "react";
import { useYValue } from "../collab/useYValue";
import { CameraContext } from "./camera-hooks";
import { createVirtualizer, VirtualizerContext } from "./frame/virtualizer";
import { readNodeBox, sameBox } from "./nodes/node-box";
import { NodeContent } from "./nodes/registry";
import { SvgLayers, type LayerEntry } from "./whiteboard/SvgLayers";
import type { BoardId, ProjectDocAccessor } from "@virta/schema";
import "./nodes/nodes.css";

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  /** Override the number of frames that can display live pages at once. */
  liveLimit?: number;
};

type Entry = LayerEntry;

function sameEntries(a: readonly Entry[], b: readonly Entry[]): boolean {
  return a.length === b.length && a.every((entry, i) => sameEntry(entry, b[i]));
}

function sameEntry(a: Entry, b: Entry | undefined): boolean {
  return b !== undefined && a.id === b.id && a.source === b.source && a.type === b.type;
}

/** One node: subscribed to its own Y.Map only, so moving it re-renders nothing else. */
const NodeView = memo(function NodeView({
  id,
  source,
  project,
}: Omit<Entry, "type"> & { project: ProjectDocAccessor }) {
  const box = useYValue(source, () => readNodeBox(source), sameBox);
  if (!box) return null;
  return (
    <div
      className="nd"
      data-node-id={id}
      data-node-type={box.type}
      style={{
        left: box.x,
        top: box.y,
        width: box.w,
        height: box.h,
        transform: box.rotation === 0 ? undefined : `rotate(${box.rotation}deg)`,
      }}
    >
      <NodeContent id={id} box={box} node={source} project={project} />
    </div>
  );
});

/**
 * Draws the nodes of a board in z-order (first = bottom), in board coordinates; it goes inside the
 * viewport layer. Frames are HTML; whiteboard nodes are SVG layers between them. The list re-renders only when nodes appear, disappear or reorder.
 */
export function NodeLayer({ project, boardId, liveLimit }: Props) {
  // Decides which frames get a live iframe (03 · Rendering).
  const camera = useContext(CameraContext);
  const virtualizer = useMemo(() => createVirtualizer(camera, liveLimit), [camera, liveLimit]);
  useLayoutEffect(() => virtualizer.connect(), [virtualizer]);
  const board = project.boards.at(boardId);
  const entries =
    useYValue(
      board?.y ?? null,
      () => {
        const nodes = board?.record("nodes");
        return readZOrder(project, boardId).flatMap((id) => {
          const source = nodes?.at(id)?.y;
          return source ? [{ id, source, type: source.get("type") }] : [];
        });
      },
      sameEntries,
    ) ?? [];
  return (
    <VirtualizerContext value={virtualizer}>
      <div className="nd-layer">
        <SvgLayers
          entries={entries}
          project={project}
          renderHtml={(entry) => <NodeView id={entry.id} source={entry.source} project={project} />}
        />
      </div>
    </VirtualizerContext>
  );
}
