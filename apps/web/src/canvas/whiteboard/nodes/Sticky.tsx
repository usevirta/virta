import { readNodeText, stickyColorOf, type StickyColor } from "@virta/schema/ops";
import { actorLabel } from "../../../collab/ui/peer-style";
import { useYValue } from "../../../collab/useYValue";
import { Annotation, useAnnotationTarget } from "../../../features/wireframe/AnnotateAction";
import { useT } from "../../../i18n/hooks";
import { Icon } from "../../../ui";
import { useAuthor } from "../author";
import { useNodeTextEdit } from "../text-edit";
import type { NodeRendererProps } from "../../nodes/registry";
import type * as Y from "yjs";

type StickyView = { text: string; color: StickyColor; author: string | undefined };

function readSticky(node: Y.Map<unknown>): StickyView {
  const author: unknown = node.get("author");
  return {
    text: readNodeText(node),
    color: stickyColorOf(node.get("color")),
    author: typeof author === "string" ? author : undefined,
  };
}

const sameSticky = (a: StickyView, b: StickyView) =>
  a.text === b.text && a.color === b.color && a.author === b.author;

/** The paper color of a sticky: the fixed palette, the same in both themes (16 · Colors). */
export const stickyFill = (color: StickyColor) => `var(--sticky-${color})`;

function tilt(id: string) {
  let hash = 0;
  for (const char of id) hash = (hash * 31 + char.charCodeAt(0)) | 0;
  return hash & 1 ? "cw" : "ccw";
}

/**
 * Sticky note (10 · Whiteboard): colored paper with its text and the author's name, drawn in the
 * whiteboard SVG. While this client edits it the text overlay replaces the text drawn here.
 */
export function Sticky({ id, box, node }: NodeRendererProps) {
  const t = useT("common");
  const view = useYValue(node, () => readSticky(node), sameSticky);
  const target = useAnnotationTarget(node);
  const editing = useNodeTextEdit(id);
  const author = useAuthor(view?.author);
  if (!view) return null;
  return (
    <>
      {target && <Annotation id={id} box={box} target={target} />}
      <g className={editing ? undefined : "wb-tilt"} data-tilt={tilt(id)}>
        <rect
          className="wb-sticky__paper"
          width={box.w}
          height={box.h}
          rx={10}
          style={{ fill: stickyFill(view.color) }}
        />
        <foreignObject width={box.w} height={box.h}>
          <div className="wb-sticky" data-color={view.color}>
            <div className="wb-sticky__text">
              {editing ? null : view.text ? (
                view.text
              ) : (
                <span className="wb-sticky__empty">{t("whiteboard.sticky.placeholder")}</span>
              )}
            </div>
            <div className="wb-sticky__foot">
              {author && <span>{actorLabel(author)}</span>}
              {target && (
                <span className="wb-annotation__name">
                  <Icon name="link" size="sm" />
                  {target.label}
                </span>
              )}
            </div>
          </div>
        </foreignObject>
      </g>
    </>
  );
}
