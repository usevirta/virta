import { SHAPE_DEFAULTS } from "@virta/schema/ops";
import { z } from "zod";
import { useYValue } from "../../../collab/useYValue";
import { smoothPath } from "../freehand";
import type { NodeRendererProps } from "../../nodes/registry";
import type * as Y from "yjs";

const Points = z.array(z.number()).max(20000).catch([]);
export function readPen(node: Y.Map<unknown>) {
  return {
    stroke: z
      .string()
      .regex(/^#(?:[\da-f]{3}|[\da-f]{6})$/i)
      .catch(SHAPE_DEFAULTS.rect.stroke)
      .parse(node.get("stroke")),
    width: z.number().positive().max(1000).catch(4).parse(node.get("width")),
  };
}
export function Freehand({ node, box }: NodeRendererProps) {
  const view = useYValue(
    node,
    () => {
      const raw: unknown = node.get("points");
      const points = Array.isArray(raw) && raw.length <= 20000 ? Points.parse(raw) : [];
      const w = Math.max(1, ...points.filter((_, i) => i % 2 === 0)),
        h = Math.max(1, ...points.filter((_, i) => i % 2 === 1));
      return { ...readPen(node), w, h, d: smoothPath(points) };
    },
    (a, b) =>
      a.d === b.d && a.width === b.width && a.stroke === b.stroke && a.w === b.w && a.h === b.h,
  );
  return view ? (
    <path
      d={view.d}
      transform={`scale(${box.w / view.w} ${box.h / view.h})`}
      stroke={view.stroke}
      vectorEffect="non-scaling-stroke"
      strokeWidth={view.width}
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
    />
  ) : null;
}
