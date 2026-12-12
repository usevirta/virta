import { newId } from "@virta/schema";
import {
  setShapeSemantic,
  createNode,
  SHAPE_DEFAULTS,
  createConnector,
  readBoardNodes,
  type BoardNode,
  type ShapeKind,
} from "@virta/schema/ops";
import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useT } from "../../i18n/hooks";
import { cx } from "../../ui";
import { useCamera, useCameraStore } from "../camera-hooks";
import { placeInSection } from "../containers/group-ops";
import { boardToScreen, clientToScreen, screenToBoard, type Point, type Rect } from "../coords";
import { useSelfUserId } from "../whiteboard/author";
import { attachableAt } from "../whiteboard/connector-routing";
import { smoothPath, strokeGeometry } from "../whiteboard/freehand";
import { ConnectorPreview, CONNECTOR_DRAG_THRESHOLD } from "./connector-tool";
import { ImageTool } from "./ImageTool";
import { nextSectionName, placeSection, sectionToolRect } from "./section-tool";
import { placeShape, shapeToolRect } from "./shape-tool";
import { placeSticky } from "./sticky-tool";
import { placeText } from "./text-tool";
import type { ToolId, ToolStore } from "./tool-store";
import type { SelectionStore } from "../selection/selection-store";
import type { TextEditStore } from "../whiteboard/text-edit";
import type { BoardId, NodeId, ProjectDocAccessor } from "@virta/schema";
import "../frame/frame-layers.css";

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  selection: SelectionStore;
  tools: ToolStore;
  edits: TextEditStore;
  /** The active tool when it is one this layer handles and the user can edit; null otherwise. */
  readOnly?: boolean;
  tool: ToolId | null;
};

const SHAPE_TOOLS: ReadonlySet<ToolId> = new Set(["rect", "ellipse", "diamond", "triangle"]);

const isShapeTool = (tool: ToolId | null): tool is ShapeKind & ToolId =>
  tool !== null && SHAPE_TOOLS.has(tool);

/** The whiteboard tools this layer handles. */
export const WHITEBOARD_TOOLS: ReadonlySet<ToolId> = new Set([
  "pen",
  "image",
  "sticky",
  "text",
  "connector",
  "section",
  "wire",
  ...SHAPE_TOOLS,
]);

type Press = {
  id: number;
  tool: ToolId;
  start: Point;
  end: Point;
  square: boolean;
  /** Connector tool: the board's nodes when the press began and the ones under each end. */
  samples?: Point[];
  nodes?: readonly BoardNode[];
  from?: BoardNode | null;
  to?: BoardNode | null;
};

/**
 * Creation tools of whiteboard nodes (10 · Whiteboard). A click with the sticky or text tool adds
 * the node under the pointer and opens its text editor; a shape tool draws the shape dragged
 * (a click makes one of the default size); the connector tool draws a connector from the press to
 * the release, each end attached to the node it starts or ends on; the section tool draws a section
 * like a shape (a click makes one of 1200 x 800), which takes in the nodes it covers. A node
 * placed inside a section becomes its child. The new node is selected and the tool goes back to
 * select, as in the mock.
 */
export function WhiteboardToolLayer({
  project,
  boardId,
  selection,
  tools,
  edits,
  tool,
  readOnly,
}: Props) {
  const camera = useCameraStore();
  const cam = useCamera(camera);
  const [surface, setSurface] = useState<HTMLDivElement | null>(null);
  // The gesture lives in a ref (events can follow each other before a render); the state only
  // draws the rubber band of a shape being dragged.
  const press = useRef<Press | null>(null);
  const [preview, setPreview] = useState<Rect | null>(null);
  const [wire, setWire] = useState<Press | null>(null);
  const [path, setPath] = useState("");
  const [point, setPoint] = useState<Point | null>(null);
  const author = useSelfUserId();
  const t = useT("common");

  // Leaving the tool (Esc, another tool) abandons a gesture in progress.
  const [wasTool, setWasTool] = useState(tool);
  if (wasTool !== tool) {
    setWasTool(tool);
    setPoint(null);
    setPath("");
    setPreview(null);
    setWire(null);
  }

  const toBoard = (event: { clientX: number; clientY: number }): Point => {
    const rect = surface?.getBoundingClientRect();
    const screen = clientToScreen(
      { x: event.clientX, y: event.clientY },
      rect ?? { left: 0, top: 0 },
    );
    return screenToBoard(screen, camera.getSnapshot());
  };

  const finish = (id: NodeId, editText: boolean) => {
    tools.reset();
    selection.set([id]);
    if (editText) edits.open(id);
  };

  const rectOf = (gesture: Press) => {
    const input = { ...gesture, zoom: camera.getSnapshot().zoom };
    return gesture.tool === "section" ? sectionToolRect(input) : shapeToolRect(input);
  };
  const drawsBox = (value: ToolId | null) =>
    isShapeTool(value) || value === "wire" || value === "section";

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (tool === null || event.button !== 0 || press.current) return;
    const point = toBoard(event);
    press.current = { id: event.pointerId, tool, start: point, end: point, square: event.shiftKey };
    if (tool === "pen") press.current.samples = [point];
    if (tool === "connector") {
      const nodes = readBoardNodes(project, boardId);
      press.current = { ...press.current, nodes, from: attachableAt(nodes, point), to: null };
    }
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // The pointer is already gone (synthetic or cancelled): the gesture still works without capture.
    }
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = press.current;
    if (current?.id === event.pointerId && tool === "pen" && current.samples) {
      const sample = toBoard(event);
      const previous = current.samples.at(-1)!;
      if (Math.hypot(previous.x - sample.x, previous.y - sample.y) * cam.zoom < 0.5) return;
      if (current.samples.length >= 9999)
        current.samples = current.samples.filter((_, index) => index % 2 === 0);
      current.samples.push(sample);
      setPath(smoothPath(current.samples.flatMap((p) => [p.x, p.y])));
      return;
    }
    if (current?.id === event.pointerId && tool === "connector") {
      const end = toBoard(event);
      press.current = {
        ...current,
        end,
        to: attachableAt(current.nodes ?? [], end, current.from?.id),
      };
      setWire(press.current);
      return;
    }
    if (current?.id !== event.pointerId || !drawsBox(tool)) return;
    press.current = { ...current, end: toBoard(event), square: event.shiftKey };
    setPreview(rectOf(press.current));
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = press.current;
    if (current?.id !== event.pointerId) return;
    press.current = null;
    if (current.tool !== tool || tool === null) return;
    const gesture = { ...current, end: toBoard(event), square: event.shiftKey };
    setPreview(null);
    setWire(null);
    const zoom = camera.getSnapshot().zoom;
    if (tool === "image") {
      setPoint(gesture.start);
      return;
    }
    if (tool === "pen" && gesture.samples) {
      setPath("");
      const geometry = strokeGeometry([...gesture.samples, gesture.end], zoom);
      const place = () =>
        createNode(project, boardId, {
          id: newId<"NodeId">(),
          type: "freehand",
          rotation: 0,
          locked: false,
          stroke: SHAPE_DEFAULTS.rect.stroke,
          ...geometry,
        });
      finish(placeInSection(project, boardId, place).id, false);
      return;
    }
    if (tool === "sticky") {
      const place = () => placeSticky(project, boardId, gesture.start, author);
      finish(placeInSection(project, boardId, place).id, true);
    } else if (tool === "text") {
      const place = () => placeText(project, boardId, gesture.start, zoom);
      finish(placeInSection(project, boardId, place).id, true);
    } else if (tool === "wire") {
      const place = () => {
        const shape = placeShape(project, boardId, "rect", rectOf(gesture));
        setShapeSemantic(project, boardId, shape.id, tools.getBlock());
        return shape;
      };
      finish(placeInSection(project, boardId, place).id, false);
    } else if (isShapeTool(tool)) {
      const place = () => placeShape(project, boardId, tool, rectOf(gesture));
      finish(placeInSection(project, boardId, place).id, false);
    } else if (tool === "section") {
      const name = nextSectionName(project, boardId, (n) =>
        t("whiteboard.section.defaultName", { n }),
      );
      finish(placeSection(project, boardId, rectOf(gesture), name).id, false);
    } else if (tool === "connector") {
      const { start, end } = gesture;
      // A click draws nothing: the tool stays for the next drag.
      if (Math.hypot(end.x - start.x, end.y - start.y) * cam.zoom < CONNECTOR_DRAG_THRESHOLD)
        return;
      const to = attachableAt(gesture.nodes ?? [], end, gesture.from?.id);
      const connector = createConnector(project, boardId, {
        start: gesture.from ? { nodeId: gesture.from.id, ...start } : start,
        end: to ? { nodeId: to.id, ...end } : end,
      });
      finish(connector.id, false);
    }
  };

  const screenRect = (rect: Rect) => {
    const origin = boardToScreen(rect, cam);
    return { left: origin.x, top: origin.y, width: rect.w * cam.zoom, height: rect.h * cam.zoom };
  };

  return (
    <>
      <ImageTool
        readOnly={!!readOnly}
        project={project}
        boardId={boardId}
        selection={selection}
        surface={surface}
        point={point}
        close={() => {
          setPoint(null);
          tools.reset();
        }}
      />
      <div
        ref={setSurface}
        className={cx("ftl", tool !== null && "ftl--active")}
        data-tool-layer="whiteboard"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          press.current = null;
          setPath("");
          setPreview(null);
          setWire(null);
        }}
      >
        {path ? (
          <svg width="100%" height="100%" aria-hidden="true">
            <path
              transform={`translate(${boardToScreen({ x: 0, y: 0 }, cam).x} ${boardToScreen({ x: 0, y: 0 }, cam).y}) scale(${cam.zoom})`}
              d={path}
              fill="none"
              stroke={SHAPE_DEFAULTS.rect.stroke}
              strokeWidth={Math.max(3, 4 / cam.zoom)}
              strokeLinecap="round"
            />
          </svg>
        ) : null}
        {preview ? (
          <div className="ftl-box" aria-hidden="true" style={screenRect(preview)} />
        ) : null}
        {wire ? (
          <ConnectorPreview
            start={wire.start}
            end={wire.end}
            from={wire.from ?? null}
            to={wire.to ?? null}
            camera={cam}
          />
        ) : null}
      </div>
    </>
  );
}
