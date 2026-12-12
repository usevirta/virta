import { DEFAULT_FONT_SIZE, readNodeText } from "@virta/schema/ops";
import { z } from "zod";
import { useYValue } from "../../../collab/useYValue";
import { PlaceholderText, WireframeOwner } from "../PlaceholderText";
import { useNodeTextEdit } from "../text-edit";
import type { NodeRendererProps } from "../../nodes/registry";
import type * as Y from "yjs";

const FontSize = z.number().positive().max(1000).catch(DEFAULT_FONT_SIZE);
const Align = z.enum(["left", "center", "right"]).catch("left");

export type TextView = { text: string; fontSize: number; align: "left" | "center" | "right" };

/** The fields of a text node, with the defaults for values a peer wrote badly. */
export function readTextView(node: Y.Map<unknown>): TextView {
  return {
    text: readNodeText(node),
    fontSize: FontSize.parse(node.get("fontSize")),
    align: Align.parse(node.get("align")),
  };
}

const sameText = (a: TextView, b: TextView) =>
  a.text === b.text && a.fontSize === b.fontSize && a.align === b.align;

/** Free text on the board (mock `.bd-text`): display font at the node's size and alignment. */
export function Text({ id, box, node }: NodeRendererProps) {
  const view = useYValue(node, () => readTextView(node), sameText);
  const editing = useNodeTextEdit(id);
  if (!view) return null;
  return (
    <foreignObject width={box.w} height={box.h} overflow="visible">
      <div className="wb-text" style={{ fontSize: view.fontSize, textAlign: view.align }}>
        {editing ? null : view.text.includes("{{") ? (
          <WireframeOwner node={node}>
            {(section) =>
              section ? <PlaceholderText section={section} text={view.text} /> : view.text
            }
          </WireframeOwner>
        ) : (
          view.text
        )}
      </div>
    </foreignObject>
  );
}
