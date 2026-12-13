import {
  connectorRouteIn,
  deleteNodes,
  nodeText,
  readNodeText,
  resizeNode,
} from "@virta/schema/ops";
import { useEffect, useRef, useSyncExternalStore, type CSSProperties } from "react";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { cx } from "../../ui";
import { useCamera, useCameraStore } from "../camera-hooks";
import { boardToScreen } from "../coords";
import { readNodeBox, sameBox, type NodeBox } from "../nodes/node-box";
import { blockTextClass, readShapeView } from "./nodes/Shape";
import { readTextView } from "./nodes/Text";
import { shapeInk, shapeTextPadding } from "./shape-path";
import { bindTextarea } from "./text-binding";
import type { TextEditStore } from "./text-edit";
import type { BoardId, NodeId, ProjectDocAccessor } from "@virta/schema";
import type * as Y from "yjs";

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  store: TextEditStore;
};

/** How the editor of a node looks and behaves, matching its renderer. */
type TextEditStyle = {
  className: string;
  style?: CSSProperties;
  /** Enter without Shift closes the editor (mock: text and shapes); otherwise it adds a line. */
  enterCloses: boolean;
};

function editStyle(node: Y.Map<unknown>, box: NodeBox): TextEditStyle | null {
  switch (box.type) {
    case "connector":
      return { className: "wb-edit--connector", enterCloses: true };
    case "sticky":
      return { className: "wb-edit--sticky", enterCloses: false };
    case "text": {
      const view = readTextView(node);
      // The field grows with its text; the node is made as tall when the edit ends.
      return {
        className: "wb-edit--text",
        style: { fontSize: view.fontSize, textAlign: view.align, height: "auto", minHeight: box.h },
        enterCloses: true,
      };
    }
    case "shape": {
      const view = readShapeView(node);
      return {
        className: cx("wb-edit--shape", blockTextClass(node)),
        style: {
          color: shapeInk(view.fill),
          padding: shapeTextPadding(view.shape, box.w, box.h),
        },
        enterCloses: true,
      };
    }
    default:
      return null;
  }
}

/**
 * When a text node's edit ends: an empty one is removed (it was just placed and left blank), a
 * longer one grows to fit its text. Emptiness is read from the document, not the field, so text a
 * collaborator typed meanwhile keeps the node.
 */
function settleTextNode(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  box: NodeBox,
  field: HTMLTextAreaElement,
) {
  const node = project.boards.at(boardId)?.record("nodes")?.at(id)?.y;
  if (!node) return;
  if (readNodeText(node).trim() === "") {
    deleteNodes(project, boardId, [id]);
    return;
  }
  const height = Math.ceil(field.scrollHeight);
  if (height > box.h) resizeNode(project, boardId, id, { x: box.x, y: box.y, w: box.w, h: height });
}

function sameStyle(a: TextEditStyle | null, b: TextEditStyle | null) {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

function Editor({ id, project, boardId, store }: Props & { id: NodeId }) {
  const t = useT("common");
  const camera = useCameraStore();
  const cam = useCamera(camera);
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const source = project.boards.at(boardId)?.record("nodes")?.at(id)?.y ?? null;
  const nodes = project.boards.at(boardId)?.record("nodes")?.y;
  const target = source?.get("type") === "connector" ? (nodes ?? null) : source;
  const box =
    useYValue(
      target,
      () => {
        const stored = source && readNodeBox(source);
        if (!source || !nodes || stored?.type !== "connector") return stored;
        const at = connectorRouteIn(nodes, source)?.label;
        return at ? { ...stored, x: at.x - 120, y: at.y - 23, w: 240, h: 46, rotation: 0 } : null;
      },
      sameBox,
    ) ?? null;
  const look =
    useYValue(
      source,
      () => {
        const nodeBox = source ? readNodeBox(source) : null;
        return source && nodeBox ? editStyle(source, nodeBox) : null;
      },
      sameStyle,
    ) ?? null;
  const ready = box !== null && look !== null;

  // Binds the field to the node's shared text, focused with the text selected (as the mock does).
  useEffect(() => {
    const field = fieldRef.current;
    const text = field ? nodeText(project, boardId, id) : null;
    if (!field || !text) return;
    const unbind = bindTextarea(field, text);
    field.focus();
    field.select();
    return unbind;
  }, [project, boardId, id, ready]);

  const done = () => {
    const field = fieldRef.current;
    if (box?.type === "text" && field && store.getSnapshot() === id) {
      settleTextNode(project, boardId, id, box, field);
    }
    store.close(id);
  };
  const doneRef = useRef(done);
  useEffect(() => {
    doneRef.current = done;
  });

  // A press anywhere outside the field ends the edit (the board takes the pointer otherwise).
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && fieldRef.current?.contains(event.target)) return;
      doneRef.current();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [store, id]);

  if (!box || !look) return null;
  const origin = boardToScreen(box, cam);
  const transform = [
    `translate(${origin.x}px, ${origin.y}px)`,
    `scale(${cam.zoom})`,
    box.rotation === 0
      ? ""
      : `translate(${box.w / 2}px, ${box.h / 2}px) rotate(${box.rotation}deg) translate(${-box.w / 2}px, ${-box.h / 2}px)`,
  ].join(" ");
  return (
    <div
      className={cx("wb-edit", look.className)}
      data-editing={id}
      style={{ width: box.w, height: box.h, transform, ...look.style }}
    >
      <textarea
        ref={fieldRef}
        className="wb-edit__field"
        aria-label={t("whiteboard.editText")}
        placeholder={
          box.type === "sticky"
            ? t("whiteboard.sticky.placeholder")
            : box.type === "text"
              ? t("whiteboard.textPlaceholder")
              : undefined
        }
        spellCheck={false}
        onBlur={done}
        onKeyDown={(event) => {
          // Enter and Esc confirm or cancel an input method's composition, not the edit.
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (
            event.key === "Escape" ||
            (event.key === "Enter" && look.enterCloses && !event.shiftKey)
          ) {
            event.preventDefault();
            event.stopPropagation();
            done();
          }
        }}
      />
    </div>
  );
}

/**
 * The in-place text editor of whiteboard nodes: a field over the node being edited, bound to its
 * Y.Text. It lives in the viewport overlay, above the selection layer, so it gets the pointer and
 * the keyboard. Blur, Esc or a press elsewhere close it.
 */
export function TextEditOverlay(props: Props) {
  const { store } = props;
  const editing = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return (
    <div className="wb-edits">
      {editing ? <Editor key={editing} id={editing} {...props} /> : null}
    </div>
  );
}
