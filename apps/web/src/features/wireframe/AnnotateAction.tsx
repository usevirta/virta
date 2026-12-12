import { NodeId, ShapeNode, transact, type BoardId, type ProjectDocAccessor } from "@virta/schema";
import {
  annotationSection,
  boundaryPoint,
  centerOf,
  createSticky,
  readNodeBox,
  readNodeText,
  setAnnotation,
  STICKY_SIZE,
  wireframeSection,
} from "@virta/schema/ops";
import { useSyncExternalStore } from "react";
import * as Y from "yjs";
import { gesturePreview } from "../../canvas/nodes/node-preview";
import { useSelfUserId } from "../../canvas/whiteboard/author";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { useLeftPanel } from "../../panels/left/left-context";
import type { NodeRendererProps } from "../../canvas/nodes/registry";
import type { SelectionStore } from "../../canvas/selection/selection-store";
import type { BoardMenuItem } from "../../shell/context-menu";
import "./annotation.css";

export function useAnnotateAction(
  project: ProjectDocAccessor,
  boardId: BoardId,
  selection: SelectionStore,
  edit?: (id: NodeId) => boolean,
) {
  const t = useT();
  const author = useSelfUserId();
  return (id: NodeId, previous: readonly NodeId[]): BoardMenuItem | null => {
    const nodes = project.boards.at(boardId)?.record("nodes");
    const target = nodes?.at(id)?.y;
    if (!target) return null;
    if (target.get("type") === "sticky" && target.has("annotates"))
      return {
        label: t("blocks.annotation.detach"),
        icon: "link",
        onSelect: () => {
          setAnnotation(project, boardId, id, null);
        },
      };
    const section = annotationSection(target);
    if (!section) return null;
    const notes = previous.filter((candidate) => {
      const note = nodes?.at(candidate)?.y;
      return (
        note?.get("type") === "sticky" &&
        (!note.has("parentId") || wireframeSection(note) === section)
      );
    });
    const existing = notes.length === 1 ? notes[0] : undefined;
    return {
      label: t("blocks.annotation.attach"),
      icon: "sticky",
      onSelect: () => {
        const box = readNodeBox(target);
        if (!box || annotationSection(target) !== section) return;
        if (existing) {
          if (setAnnotation(project, boardId, existing, id)) selection.set([existing]);
          return;
        }
        transact(project.doc, "user", () => {
          const note = createSticky(project, boardId, {
            ...STICKY_SIZE,
            x: box.x + box.w + 32,
            y: box.y,
            author,
          });
          setAnnotation(project, boardId, note.id, id);
          selection.set([note.id]);
          edit?.(note.id);
        });
      },
    };
  };
}

export function useAnnotationTarget(node: NodeRendererProps["node"]) {
  const t = useT();
  const targetId = useYValue(node, () => NodeId.safeParse(node.get("annotates")).data);
  const owner = node.parent;
  const nodes = targetId && owner instanceof Y.Map ? owner : null;
  const target = useYValue(nodes, () => {
    const candidate: unknown = targetId && nodes?.get(targetId);
    if (!(candidate instanceof Y.Map)) return null;
    const section = wireframeSection(node);
    return section && section === annotationSection(candidate) ? candidate : null;
  });
  return useYValue(
    target ?? null,
    () => {
      if (!target || !targetId) return null;
      const bounds = readNodeBox(target);
      const semantic = target.has("component")
        ? undefined
        : ShapeNode.shape.semantic.safeParse(target.get("semantic")).data;
      const screen = ShapeNode.shape.screen.safeParse(target.get("screen")).data;
      return (
        bounds && {
          targetId,
          bounds,
          label:
            screen?.key ||
            bounds.name ||
            readNodeText(target) ||
            (semantic ? t(`blocks.labels.${semantic}`) : t("blocks.annotation.block")),
        }
      );
    },
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
}

type Props = Pick<NodeRendererProps, "id" | "box"> & {
  target: NonNullable<ReturnType<typeof useAnnotationTarget>>;
};
const noop = () => () => undefined;
const subscribePreview = (notify: () => void) => gesturePreview.subscribe(notify);

export function Annotation({ id, box, target }: Props) {
  const selection = useLeftPanel()?.selection;
  const hot = useSyncExternalStore(
    selection?.subscribe ?? noop,
    () => selection?.has(id) || selection?.has(target.targetId),
  );
  const preview = useSyncExternalStore(subscribePreview, () =>
    gesturePreview.get()?.to.get(target.targetId),
  );
  const other = preview ?? target.bounds;
  const start = boundaryPoint(box, centerOf(other));
  const end = boundaryPoint(other, centerOf(box));
  return (
    <g className="wb-annotation" data-hot={hot || undefined} pointerEvents="none">
      <g
        transform={`rotate(${-box.rotation} ${box.w / 2} ${box.h / 2}) translate(${-box.x} ${-box.y})`}
      >
        <path d={`M${start.x} ${start.y} L${end.x} ${end.y}`} strokeDasharray="2 7" />
        <circle cx={end.x} cy={end.y} r={6} />
      </g>
    </g>
  );
}
