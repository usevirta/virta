import { Fragment, memo, useEffect, useRef, useState, type ReactNode } from "react";
import { useYValue } from "../../collab/useYValue";
import { readNodeBox, sameBox, type NodeBox } from "../nodes/node-box";
import { NODE_PREVIEW_EVENT, type NodePreview } from "../nodes/node-preview";
import { splitLayers } from "./layers";
import { Connector } from "./nodes/Connector";
import { Freehand } from "./nodes/Freehand";
import { Image } from "./nodes/Image";
import { Shape } from "./nodes/Shape";
import { Sticky } from "./nodes/Sticky";
import { Text } from "./nodes/Text";
import type { NodeRenderer } from "../nodes/registry";
import type { NodeId, NodeType, ProjectDocAccessor } from "@virta/schema";
import type * as Y from "yjs";
import "./whiteboard.css";

/** Node types drawn in the whiteboard SVG layers; every other type is HTML (frames). */
const svgRenderers: Partial<Record<NodeType, NodeRenderer>> = {
  sticky: Sticky,
  text: Text,
  shape: Shape,
  freehand: Freehand,
  image: Image,
  connector: Connector,
};

export function drawsInSvg(type: unknown): boolean {
  return typeof type === "string" && type in svgRenderers;
}

export type LayerEntry = { id: NodeId; type: unknown; source: Y.Map<unknown> };

/** One whiteboard node: a group in board units, subscribed to its own Y.Map only. */
const SvgNode = memo(function SvgNode({
  id,
  source,
  project,
}: Omit<LayerEntry, "type"> & { project: ProjectDocAccessor }) {
  const stored = useYValue(source, () => readNodeBox(source), sameBox) ?? null;
  const ref = useRef<SVGGElement>(null);
  // The geometry a selection gesture shows, for the stored box it started from.
  const [preview, setPreview] = useState<{ base: NodeBox; box: NodePreview } | null>(null);
  useEffect(() => {
    const element = ref.current;
    if (!element || !stored) return;
    const onPreview = (event: Event) => {
      if (event instanceof CustomEvent)
        setPreview({ base: stored, box: event.detail as NodePreview });
    };
    element.addEventListener(NODE_PREVIEW_EVENT, onPreview);
    return () => {
      element.removeEventListener(NODE_PREVIEW_EVENT, onPreview);
    };
  }, [stored]);
  // A preview stops applying once the document has the box (committed, undone or changed).
  const box = stored && preview?.base === stored ? { ...stored, ...preview.box } : stored;
  const Renderer = box ? svgRenderers[box.type] : undefined;
  if (!box || !Renderer) return null;
  const rotate = box.rotation === 0 ? "" : ` rotate(${box.rotation} ${box.w / 2} ${box.h / 2})`;
  // A connector draws in board coordinates, from its ends (they follow other nodes).
  const transform = box.type === "connector" ? undefined : `translate(${box.x} ${box.y})${rotate}`;
  return (
    <g
      ref={ref}
      className="wb-node"
      data-node-id={id}
      data-node-type={box.type}
      transform={transform}
    >
      <Renderer id={id} box={box} node={source} project={project} />
    </g>
  );
});

type Props = {
  /** The board's nodes in z-order (first = bottom). */
  entries: readonly LayerEntry[];
  project: ProjectDocAccessor;
  /** Draws a node that is not a whiteboard node (a frame), between the SVG layers. */
  renderHtml: (entry: LayerEntry) => ReactNode;
};

/**
 * Whiteboard nodes in SVG layers below and above the frames, following the board's z-order:
 * each run of whiteboard nodes between two frames is one SVG (see `splitLayers`).
 */
export function SvgLayers({ entries, project, renderHtml }: Props) {
  return splitLayers(entries, (entry) => drawsInSvg(entry.type)).map((group) =>
    group.kind === "html" ? (
      <Fragment key={group.key}>{renderHtml(group.entry)}</Fragment>
    ) : (
      <svg key={group.key} className="wb-layer" width={1} height={1}>
        {group.entries.map((entry) => (
          <SvgNode key={entry.id} id={entry.id} source={entry.source} project={project} />
        ))}
      </svg>
    ),
  );
}
