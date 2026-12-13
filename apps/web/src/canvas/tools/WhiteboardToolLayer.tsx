import { newId } from "@virta/schema";
import {
  createNode,
  SHAPE_DEFAULTS,
  createConnector,
  type BoardNode,
  type ShapeKind,
} from "@virta/schema/ops";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useT } from "../../i18n/hooks";
import { cx } from "../../ui";
import { useCamera, useCameraStore } from "../camera-hooks";
import { placeInSection } from "../containers/group-ops";
import { boardToScreen, clientToScreen, screenToBoard, type Point, type Rect } from "../coords";
import { useBoardNodes } from "../selection/board-nodes";
import { useSelfUserId } from "../whiteboard/author";
import { attachableAt, bindAt } from "../whiteboard/connector-routing";
import { smoothPath, strokeGeometry } from "../whiteboard/freehand";
import { ConnectorPreview, ConnectorTarget, CONNECTOR_DRAG_THRESHOLD } from "./connector-tool";
import { ImageTool } from "./ImageTool";
import { nextSectionName, placeSection, sectionToolRect } from "./section-tool";
import { placeBlock, placeShape, shapeToolRect } from "./shape-tool";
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
  samples?: Point[];
  from?: BoardNode | null;
  to?: BoardNode | null;
  altStart?: boolean;
  altEnd?: boolean;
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
  const pending = useRef<Press | null>(null);
  const targets = useBoardNodes(project, boardId, tool === "connector");
  const [hover, setHover] = useState<BoardNode | null>(null);
  const [path, setPath] = useState("");
  const [point, setPoint] = useState<Point | null>(null);
  const author = useSelfUserId();
  const t = useT("common");

  // Leaving the tool (Esc, another tool) abandons a gesture in progress.
  const [wasTool, setWasTool] = useState(tool);
  if (wasTool !== tool) {
    setWasTool(tool);
    setHover(null);
    setPoint(null);
    setPath("");
    setPreview(null);
    setWire(null);
  }

  useEffect(() => {
    press.current = null;
    pending.current = null;
    if (tool !== "connector") return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        press.current = null;
        setWire(null);
        pending.current = null;
        setHover(null);
      }
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [tool]);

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
      press.current = pending.current
        ? { ...pending.current, id: event.pointerId }
        : {
            ...press.current,
            altStart: event.altKey,
            from: attachableAt(targets, point, undefined, cam.zoom),
            to: null,
          };
      setHover(null);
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
    if (tool === "connector" && !current && !pending.current) {
      setHover(attachableAt(targets, toBoard(event), undefined, cam.zoom));
      return;
    }
    const source = current ?? pending.current;
    if (source && (!current || current.id === event.pointerId) && tool === "connector") {
      const end = toBoard(event);
      const next = {
        ...source,
        end,
        altEnd: event.altKey,
        to: attachableAt(targets, end, source.from?.id, cam.zoom),
      };
      if (current) press.current = next;
      setWire(next);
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
      finish(placeBlock(project, boardId, tools.getBlock(), rectOf(gesture)).id, false);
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
      if (Math.hypot(end.x - start.x, end.y - start.y) * zoom < CONNECTOR_DRAG_THRESHOLD) {
        pending.current = gesture.from && !pending.current ? gesture : null;
        return;
      }
      pending.current = null;
      const to = attachableAt(targets, end, gesture.from?.id, zoom);
      const connector = createConnector(project, boardId, {
        start: bindAt(gesture.from ?? null, start, end, gesture.altStart),
        end: bindAt(to, end, start, event.altKey),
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
        onPointerLeave={() => setHover(null)}
        onPointerCancel={() => {
          pending.current = null;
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
        {hover && !wire && (
          <svg className="wb-conn-sel" aria-hidden="true">
            <g transform={`translate(${cam.x} ${cam.y}) scale(${cam.zoom})`}>
              <ConnectorTarget node={hover} zoom={cam.zoom} />
            </g>
          </svg>
        )}
        {wire ? (
          <ConnectorPreview
            start={bindAt(wire.from ?? null, wire.start, wire.end, wire.altStart)}
            end={bindAt(wire.to ?? null, wire.end, wire.start, wire.altEnd)}
            from={wire.from ?? null}
            to={wire.to ?? null}
            camera={cam}
          />
        ) : null}
      </div>
    </>
  );
}
