import { ensureNodeText, readNodeText } from "@virta/schema/ops";
import { useEffect, useRef } from "react";
import * as Y from "yjs";
import { useTextLock } from "../../canvas/text-editing/cooperative-lock";
import { bindTextarea } from "../../canvas/whiteboard/text-binding";
import { useYValue } from "../../collab/useYValue";
import { Textarea } from "../../ui";
import type { BoardId, NodeId, ProjectDocAccessor } from "@virta/schema";

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  nodeId: NodeId;
  label: string;
  rows?: number;
  readOnly?: boolean;
};

const sharedText = (node: Y.Map<unknown> | null) => {
  const text: unknown = node?.get("text");
  return text instanceof Y.Text ? text : null;
};

/**
 * The text of a whiteboard node in the inspector, bound to its Y.Text like the in-place editor.
 * Focusing it takes the node's cooperative text lock: while someone else edits the node the field
 * gives the focus back and a hint names them.
 */
export function NodeTextField({ project, boardId, nodeId, label, rows = 3, readOnly }: Props) {
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const node = project.boards.at(boardId)?.record("nodes")?.at(nodeId)?.y ?? null;
  const text = useYValue(node, () => sharedText(node)) ?? null;
  const plain = useYValue(node, () => (node && !sharedText(node) ? readNodeText(node) : null));
  const { begin, end } = useTextLock(nodeId);

  useEffect(() => {
    const field = fieldRef.current;
    if (!field) return;
    if (text) return bindTextarea(field, text);
    field.value = plain ?? "";
  }, [text, plain]);

  return (
    <Textarea
      ref={fieldRef}
      aria-label={label}
      rows={rows}
      readOnly={readOnly}
      onFocus={(event) => {
        if (readOnly) return;
        if (!begin()) {
          event.currentTarget.blur();
          return;
        }
        // A text stored plain by older writers becomes shared once someone edits it.
        if (!text) ensureNodeText(project, boardId, nodeId);
      }}
      onBlur={end}
    />
  );
}
