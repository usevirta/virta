import { DEFAULT_RADIUS, DEFAULT_STROKE_WIDTH, readNodeText, SHAPE_KINDS } from "@virta/schema/ops";
import { z } from "zod";
import { useYValue } from "../../../collab/useYValue";
import { isPolygon, polygonPath, shapeInk, shapeTextPadding } from "../shape-path";
import { useNodeTextEdit } from "../text-edit";
import type { NodeRendererProps } from "../../nodes/registry";
import type { ShapeKind } from "@virta/schema/ops";
import type * as Y from "yjs";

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

/**
 * Shape node (03 · Node types): rectangle, ellipse, diamond or triangle with fill, stroke and an
 * optional text centered inside (mock `.bd-shape`; the triangle comes from the spec).
 */
export function Shape({ id, box, node }: NodeRendererProps) {
  const view = useYValue(node, () => readShapeView(node), sameShape);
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
    </>
  );
}
