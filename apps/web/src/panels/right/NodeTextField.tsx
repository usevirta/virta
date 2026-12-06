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
  /** The shared text field of the node: `text`, or `label` for a connector. */
  field?: "text" | "label";
};

const sharedText = (node: Y.Map<unknown> | null, field: "text" | "label") => {
  const text: unknown = node?.get(field);
  return text instanceof Y.Text ? text : null;
};

const plainText = (node: Y.Map<unknown>, field: "text" | "label") => {
  const text: unknown = node.get(field);
  return typeof text === "string" ? text : "";
};

/**
 * The text of a whiteboard node in the inspector, bound to its Y.Text like the in-place editor.
 * Focusing it takes the node's cooperative text lock: while someone else edits the node the field
 * gives the focus back and a hint names them. A text an old peer stored plain is shown read only
 * until the server shares it (`followLegacyNodeText`): creating the Y.Text here could lose typing.
 */
export function NodeTextField({
  project,
  boardId,
  nodeId,
  label,
  rows = 3,
  readOnly,
  field = "text",
}: Props) {
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const node = project.boards.at(boardId)?.record("nodes")?.at(nodeId)?.y ?? null;
  const text = useYValue(node, () => sharedText(node, field)) ?? null;
  const plain = useYValue(node, () =>
    node && !sharedText(node, field) ? plainText(node, field) : null,
  );
  const { begin, end } = useTextLock(nodeId);
  const locked = readOnly === true || !text;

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
      readOnly={locked}
      onFocus={(event) => {
        if (locked) return;
        if (!begin()) event.currentTarget.blur();
      }}
      onBlur={end}
    />
  );
}
