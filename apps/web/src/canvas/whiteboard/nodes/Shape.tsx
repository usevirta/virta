import { NodeId, ShapeNode, WireframeLayout } from "@virta/schema";
import {
  blockSemantic,
  DEFAULT_RADIUS,
  DEFAULT_STROKE_WIDTH,
  readNodeText,
  SHAPE_KINDS,
} from "@virta/schema/ops";
import { useSyncExternalStore } from "react";
import * as Y from "yjs";
import { z } from "zod";
import { useYValue } from "../../../collab/useYValue";
import { ComponentBlock } from "../../../features/wireframe/ComponentBlock";
import { ScreenLabel } from "../../../features/wireframe/ScreenPanel";
import { useT, useFormat } from "../../../i18n/hooks";
import { useLeftPanel } from "../../../panels/left/left-context";
import { Badge, Icon } from "../../../ui";
import { isPolygon, polygonPath, shapeInk, shapeTextPadding } from "../shape-path";
import { useNodeTextEdit } from "../text-edit";
import type { NodeRendererProps } from "../../nodes/registry";
import type { ShapeKind } from "@virta/schema/ops";

const Kind = z.enum(SHAPE_KINDS).catch("rect");
const Paint = z.string().max(200).catch("#FFFFFF");
const Stroke = z.string().max(200).catch("#16191E");
const Width = z.number().nonnegative().max(1000).catch(DEFAULT_STROKE_WIDTH);
const Radius = z.number().nonnegative().max(100000).catch(DEFAULT_RADIUS);

export type ShapeView = {
  shape: ShapeKind;
  fill: string;
  stroke: string;
  strokeWidth: number;
  radius: number;
  text: string;
};

/** The fields of a shape, with the defaults for values a peer wrote badly. */
export function readShapeView(node: Y.Map<unknown>): ShapeView {
  return {
    shape: Kind.parse(node.get("shape")),
    fill: Paint.parse(node.get("fill")),
    stroke: Stroke.parse(node.get("stroke")),
    strokeWidth: Width.parse(node.get("strokeWidth")),
    radius: Radius.parse(node.get("radius") ?? DEFAULT_RADIUS),
    text: readNodeText(node),
  };
}

const sameShape = (a: ShapeView, b: ShapeView) =>
  a.shape === b.shape &&
  a.fill === b.fill &&
  a.stroke === b.stroke &&
  a.strokeWidth === b.strokeWidth &&
  a.radius === b.radius &&
  a.text === b.text;

/** The outline of a shape in a `w` x `h` box, its stroke kept inside the box. */
function Outline({ view, w, h }: { view: ShapeView; w: number; h: number }) {
  const inset = view.strokeWidth / 2;
  const paint = { fill: view.fill, stroke: view.stroke, strokeWidth: view.strokeWidth };
  if (isPolygon(view.shape)) {
    return (
      <path
        className="wb-shape__outline"
        d={polygonPath(view.shape, w, h, inset)}
        strokeLinejoin="round"
        style={paint}
      />
    );
  }
  const width = Math.max(0, w - 2 * inset);
  const height = Math.max(0, h - 2 * inset);
  if (view.shape === "ellipse") {
    return (
      <ellipse
        className="wb-shape__outline"
        cx={w / 2}
        cy={h / 2}
        rx={width / 2}
        ry={height / 2}
        style={paint}
      />
    );
  }
  const radius = Math.min(view.radius, width / 2, height / 2);
  return (
    <rect
      className="wb-shape__outline"
      x={inset}
      y={inset}
      width={width}
      height={height}
      rx={radius}
      style={paint}
    />
  );
}

/** Subscribe only to the ancestor chain, so a group move or a section role change updates the chip. */
function BlockLabels({
  node,
  shape,
  visited = [],
}: {
  node: Y.Map<unknown>;
  shape: NodeRendererProps;
  visited?: Y.Map<unknown>[];
}) {
  const parentId = useYValue(node, () => NodeId.safeParse(node.get("parentId")).data);
  const owner = node.parent;
  const parent: unknown = owner instanceof Y.Map && parentId ? owner.get(parentId) : null;
  const section = useYValue(parent instanceof Y.Map ? parent : null, () =>
    parent instanceof Y.Map && parent.get("type") === "section"
      ? parent.get("role") === "wireframe"
      : null,
  );
  if (section === null && parent instanceof Y.Map && !visited.includes(parent))
    return <BlockLabels node={parent} shape={shape} visited={[...visited, node]} />;
  return <Labels shape={shape} active={!!section} />;
}

const layoutIcons = {
  row: "layoutRow",
  column: "layoutCol",
  grid: "layoutGrid",
  stack: "layers",
} as const;

const noopSubscribe = () => () => undefined;
function Labels({
  shape: { node, id, box, project },
  active,
}: {
  shape: NodeRendererProps;
  active: boolean;
}) {
  const t = useT();
  const format = useFormat();
  const selection = useLeftPanel()?.selection;
  const selected = useSyncExternalStore(selection?.subscribe ?? noopSubscribe, () =>
    selection?.has(id),
  );
  const type = useYValue(node, () => blockSemantic(node));
  const layout = useYValue(
    node,
    () => (active ? WireframeLayout.safeParse(node.get("layout")).data : undefined),
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  const repeat = useYValue(node, () =>
    active ? ShapeNode.shape.repeat.safeParse(node.get("repeat")).data : undefined,
  );
  let label = layout ? t(`blocks.layout.${layout.kind}`) : "";
  if (layout?.kind === "grid")
    label = t("blocks.layout.gridLabel", { columns: format.number(layout.columns ?? 2) });
  if (layout?.gap !== undefined)
    label = t("blocks.layout.label", { kind: label, gap: format.number(layout.gap) });
  if (layout?.padding !== undefined)
    label = t("blocks.layout.padded", { label, padding: format.number(layout.padding) });
  return (
    <foreignObject width={box.w} height={box.h} pointerEvents="none" overflow="visible">
      {active && <ScreenLabel project={project} node={node} />}
      {active && <ComponentBlock project={project} node={node} />}
      {type && (
        <Badge className="wb-semantic" data-dormant={active ? undefined : true}>
          {t(`blocks.labels.${type}`)}
        </Badge>
      )}
      {layout && (
        <Badge className="wb-layout" tone={selected ? "accent" : undefined}>
          <Icon name={layoutIcons[layout.kind]} size="sm" />
          {label}
        </Badge>
      )}
      {repeat && (
        <Badge className="wb-repeat" tone={selected ? "solid" : undefined}>
          {t("blocks.layout.badge", { value: format.number(repeat, { useGrouping: false }) })}
        </Badge>
      )}
    </foreignObject>
  );
}

/**
 * Shape node (03 · Node types): rectangle, ellipse, diamond or triangle with fill, stroke and an
 * optional text centered inside (mock `.bd-shape`; the triangle comes from the spec).
 */
export function Shape(props: NodeRendererProps) {
  const { id, box, node } = props;
  const view = useYValue(node, () => readShapeView(node), sameShape);
  const labels = useYValue(
    node,
    () =>
      node.has("screen") ||
      node.has("component") ||
      node.has("semantic") ||
      node.has("layout") ||
      node.has("repeat"),
  );
  const editing = useNodeTextEdit(id);
  if (!view) return null;
  return (
    <>
      <Outline view={view} w={box.w} h={box.h} />
      {view.text && !editing ? (
        <foreignObject width={box.w} height={box.h}>
          <div
            className="wb-shape__text"
            style={{
              color: shapeInk(view.fill),
              padding: shapeTextPadding(view.shape, box.w, box.h),
            }}
          >
            {view.text}
          </div>
        </foreignObject>
      ) : null}
      {labels ? <BlockLabels node={node} shape={props} /> : null}
    </>
  );
}
