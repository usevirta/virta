import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { NodeId, projectDoc, projectDocToJSON, type Node, type ProjectDocAccessor } from "../index";
import { readBoardNodes } from "./board-nodes";
import {
  boundaryPoint,
  connectorEndsIn,
  resolveAnchor,
  projectAnchor,
  resolveConnectorEnds,
  sideMidpoint,
  sideToward,
  type ConnectorEnd,
} from "./connector-geometry";
import { createConnector, setConnectorEnd } from "./connector-ops";
import { routeConnector, nearestOnRoute } from "./connector-routing";
import { connectedCopy, deleteNodes, duplicateNodes, moveNodes } from "./node-ops";
import { BOARD, emptyProject, projectWith, testUndo } from "./node-test-utils";
import { setWhiteboardFields } from "./whiteboard-ops";

const id = (value: string) => NodeId.parse(value);
const A = id("shape0000001");
const B = id("shape0000002");

const shape = (nodeId: NodeId, x: number, y: number): Node => ({
  id: nodeId,
  type: "shape",
  shape: "rect",
  x,
  y,
  w: 100,
  h: 50,
  rotation: 0,
  locked: false,
  fill: "#FFFFFF",
  stroke: "#000000",
  strokeWidth: 2,
  text: "",
});

/** Two shapes side by side: A at (0, 0) and B at (300, 0), both 100 x 50. */
const twoShapes = () => projectWith([shape(A, 0, 0), shape(B, 300, 0)]);

const nodes = (project: ProjectDocAccessor) => project.boards.at(BOARD)?.record("nodes");
const fields = (project: ProjectDocAccessor, nodeId: string) =>
  nodes(project)?.at(nodeId as NodeId)?.y;
const endOf = (project: ProjectDocAccessor, nodeId: string, which: "start" | "end") =>
  fields(project, nodeId)?.get(which) as ConnectorEnd | undefined;
const boxOf = (project: ProjectDocAccessor, nodeId: string) =>
  readBoardNodes(project, BOARD).find((node) => node.id === nodeId)?.box;

/** Two peers that start from the same document. */
function fork(seed: ProjectDocAccessor): [ProjectDocAccessor, ProjectDocAccessor] {
  const pair = [new Y.Doc(), new Y.Doc()].map((doc) => {
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(seed.doc));
    return projectDoc(doc);
  });
  return [pair[0] as ProjectDocAccessor, pair[1] as ProjectDocAccessor];
}

function sync(a: ProjectDocAccessor, b: ProjectDocAccessor) {
  const toB = Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(b.doc));
  const toA = Y.encodeStateAsUpdate(b.doc, Y.encodeStateVector(a.doc));
  Y.applyUpdate(b.doc, toB);
  Y.applyUpdate(a.doc, toA);
}

describe("connector geometry", () => {
  const box = { x: 0, y: 0, w: 100, h: 50, rotation: 0 };

  it("puts an end where the line from the center crosses the box, plus the gap", () => {
    expect(boundaryPoint(box, { x: 300, y: 25 })).toEqual({ x: 100, y: 25 });
    expect(boundaryPoint(box, { x: 300, y: 25 }, 14)).toEqual({ x: 114, y: 25 });
    expect(boundaryPoint(box, { x: 50, y: -500 }, 10)).toEqual({ x: 50, y: -10 });
    // A diagonal toward a far corner leaves through the nearer side (the box is wider than tall).
    expect(boundaryPoint(box, { x: 150, y: 125 })).toEqual({ x: 75, y: 50 });
    // The center itself has no direction.
    expect(boundaryPoint(box, { x: 50, y: 25 })).toEqual({ x: 50, y: 25 });
  });

  it("follows the rotation of the box", () => {
    const turned = { ...box, rotation: 90 };
    // Rotated a quarter turn, the 100 x 50 box spans 50 wide and 100 tall around (50, 25).
    const point = boundaryPoint(turned, { x: 50, y: 500 });
    expect(point.x).toBeCloseTo(50);
    expect(point.y).toBeCloseTo(75);
    // Straight below on the board is the box's own right side, turned.
    expect(sideToward(turned, { x: 50, y: 500 })).toBe("right");
    const mid = sideMidpoint(turned, "right", 0);
    expect(mid.x).toBeCloseTo(50);
    expect(mid.y).toBeCloseTo(75);
  });

  it("picks the side the line crosses, by the box's proportions", () => {
    expect(sideToward(box, { x: 300, y: 25 })).toBe("right");
    expect(sideToward(box, { x: -300, y: 60 })).toBe("left");
    expect(sideToward(box, { x: 60, y: 300 })).toBe("bottom");
    expect(sideToward(box, { x: 120, y: -40 })).toBe("top");
  });

  it("resolves attached ends per style and keeps free ends where they are", () => {
    const boxes: Record<string, typeof box> = {
      a: box,
      b: { x: 300, y: 100, w: 100, h: 50, rotation: 0 },
    };
    const lookup = (nodeId: string) => boxes[nodeId] ?? null;
    const view = {
      start: { nodeId: "a", x: 0, y: 0 },
      end: { nodeId: "b", x: 0, y: 0 },
    };
    const straight = resolveConnectorEnds({ ...view, style: "straight" }, lookup, 0);
    expect(straight.start.point.x).toBeCloseTo(100);
    expect(straight.start.point.y).toBeCloseTo(41.67);
    expect(straight.end.point.x).toBeCloseTo(300);
    expect(straight.end.point.y).toBeCloseTo(108.33);
    const elbow = resolveConnectorEnds({ ...view, style: "elbow" }, lookup, 0);
    expect(elbow.start).toMatchObject({ point: { x: 100, y: 25 }, direction: { x: 1, y: 0 } });
    expect(elbow.end).toMatchObject({ point: { x: 300, y: 125 }, direction: { x: -1, y: 0 } });
    const free = resolveConnectorEnds(
      { start: { x: 10, y: 10 }, end: { nodeId: "gone", x: 500, y: 10 }, style: "curved" },
      lookup,
    );
    expect(free.start).toMatchObject({ point: { x: 10, y: 10 }, direction: { x: 1, y: 0 } });
    expect(free.end).toMatchObject({ point: { x: 500, y: 10 }, box: null });
  });
});

describe("connectors", () => {
  it("creates an attached connector with an empty shared label, ends stored where drawn", () => {
    const project = twoShapes();
    const connector = createConnector(project, BOARD, {
      start: { nodeId: A, x: 0, y: 0 },
      end: { nodeId: B, x: 0, y: 0 },
    });
    expect(connector).toMatchObject({
      type: "connector",
      style: "straight",
      startCap: "none",
      endCap: "arrow",
      dashed: false,
      label: "",
      start: { nodeId: A, x: 105, y: 25 },
      end: { nodeId: B, x: 295, y: 25 },
    });
    expect(fields(project, connector.id)?.get("label")).toBeInstanceOf(Y.Text);
    expect(boxOf(project, connector.id)).toMatchObject({ x: 105, y: 25, w: 190, h: 0 });
    expect(() => projectDocToJSON(project.doc)).not.toThrow();
  });

  it("stores an end as free when its node is missing, or itself a connector", () => {
    const project = twoShapes();
    const first = createConnector(project, BOARD, {
      start: { x: 0, y: 0 },
      end: { nodeId: id("missing00001"), x: 40, y: 40 },
    });
    expect(first.end).toEqual({ x: 40, y: 40 });
    const second = createConnector(project, BOARD, {
      start: { nodeId: first.id, x: 1, y: 2 },
      end: { x: 3, y: 4 },
    });
    expect(second.start).toEqual({ x: 1, y: 2 });
  });

  it("never attaches both ends to the same node", () => {
    const project = twoShapes();
    const connector = createConnector(project, BOARD, {
      start: { nodeId: A, x: 0, y: 0 },
      end: { nodeId: A, x: 50, y: 200 },
    });
    expect(connector.start.nodeId).toBe(A);
    expect(connector.end).toEqual({ x: 50, y: 200 });
    // Dragging the free end onto the node the other end is on leaves it free there.
    expect(setConnectorEnd(project, BOARD, connector.id, "end", { nodeId: A, x: 40, y: 20 })).toBe(
      true,
    );
    expect(endOf(project, connector.id, "end")).toEqual({ x: 40, y: 20 });
    expect(setConnectorEnd(project, BOARD, connector.id, "end", { nodeId: B, x: 0, y: 0 })).toBe(
      true,
    );
    expect(setConnectorEnd(project, BOARD, connector.id, "start", { nodeId: B, x: 0, y: 0 })).toBe(
      true,
    );
    expect(endOf(project, connector.id, "start")).not.toHaveProperty("nodeId");
  });

  it("follows a moved node (component of the read, nothing written to the connector)", () => {
    const project = twoShapes();
    const connector = createConnector(project, BOARD, {
      start: { nodeId: A, x: 0, y: 0 },
      end: { nodeId: B, x: 0, y: 0 },
    });
    const before = endOf(project, connector.id, "end");
    moveNodes(project, BOARD, [B], 0, 200);
    expect(endOf(project, connector.id, "end")).toEqual(before);
    const box = boxOf(project, connector.id);
    // B now sits at (300, 200): the end moves to its upper left, the start leaves A's bottom.
    expect(box?.y).toBeGreaterThan(25);
    expect((box?.y ?? 0) + (box?.h ?? 0)).toBeCloseTo(195.76);
  });

  it("moves free ends with the connector and leaves attached ones on their node", () => {
    const project = twoShapes();
    const connector = createConnector(project, BOARD, {
      start: { nodeId: A, x: 0, y: 0 },
      end: { x: 600, y: 300 },
    });
    const start = endOf(project, connector.id, "start");
    moveNodes(project, BOARD, [connector.id], 10, -20);
    expect(endOf(project, connector.id, "end")).toEqual({ x: 610, y: 280 });
    expect(endOf(project, connector.id, "start")).toEqual(start);
  });

  it("attaches and detaches an end in one undoable step", () => {
    const project = twoShapes();
    const connector = createConnector(project, BOARD, {
      start: { nodeId: A, x: 0, y: 0 },
      end: { x: 600, y: 25 },
    });
    const undo = testUndo(project);
    expect(setConnectorEnd(project, BOARD, connector.id, "end", { nodeId: B, x: 0, y: 0 })).toBe(
      true,
    );
    expect(endOf(project, connector.id, "end")).toEqual({ nodeId: B, x: 295, y: 25 });
    undo.undo();
    expect(endOf(project, connector.id, "end")).toEqual({ x: 600, y: 25 });
    setConnectorEnd(project, BOARD, connector.id, "end", { x: 700, y: 80 });
    expect(endOf(project, connector.id, "end")).toEqual({ x: 700, y: 80 });
    undo.destroy();
  });

  it("detaches the end at its last position when the node is deleted; undo reattaches", () => {
    const project = twoShapes();
    const connector = createConnector(project, BOARD, {
      start: { nodeId: A, x: 0, y: 0 },
      end: { nodeId: B, x: 0, y: 0 },
    });
    moveNodes(project, BOARD, [B], 100, 0);
    const undo = testUndo(project);
    expect(deleteNodes(project, BOARD, [B])).toEqual([B]);
    // B was at (400, 0): the end stays where it was drawn, left of B by the gap.
    expect(endOf(project, connector.id, "end")).toEqual({ x: 395, y: 25 });
    expect(endOf(project, connector.id, "start")).toMatchObject({ nodeId: A });
    undo.undo();
    expect(endOf(project, connector.id, "end")).toMatchObject({ nodeId: B });
    undo.destroy();
  });

  it("keeps the connector when a node is deleted together with it, and duplicates with it", () => {
    const project = twoShapes();
    const connector = createConnector(project, BOARD, {
      start: { nodeId: A, x: 0, y: 0 },
      end: { nodeId: B, x: 0, y: 0 },
    });
    const copies = duplicateNodes(project, BOARD, [A, B, connector.id]);
    const copy = copies[2] ?? "";
    expect(endOf(project, copy, "start")?.nodeId).toBe(copies[0]);
    expect(deleteNodes(project, BOARD, [A, connector.id]).sort()).toEqual([A, connector.id].sort());
    expect(fields(project, connector.id)).toBeUndefined();
  });

  it("edits style, caps, stroke and dashes field by field", () => {
    const project = twoShapes();
    const connector = createConnector(project, BOARD, {
      start: { x: 0, y: 0 },
      end: { x: 9, y: 9 },
    });
    expect(
      setWhiteboardFields(project, BOARD, connector.id, {
        style: "elbow",
        startCap: "dot",
        endCap: "none",
        stroke: "#5B3DF5",
        dashed: true,
      }),
    ).toBe(true);
    expect(fields(project, connector.id)?.toJSON()).toMatchObject({
      style: "elbow",
      startCap: "dot",
      endCap: "none",
      stroke: "#5B3DF5",
      dashed: true,
    });
    // Fields of other types and bad values are ignored.
    expect(
      setWhiteboardFields(project, BOARD, connector.id, {
        fill: "#000000",
        style: "wavy" as never,
      }),
    ).toBe(false);
  });
});

describe("connectors with peers", () => {
  it("merges a node moved by one peer with a connector attached to it by the other", () => {
    const seed = twoShapes();
    const connector = createConnector(seed, BOARD, {
      start: { nodeId: A, x: 0, y: 0 },
      end: { x: 600, y: 25 },
    });
    const [mover, attacher] = fork(seed);
    moveNodes(mover, BOARD, [B], 0, 300);
    setConnectorEnd(attacher, BOARD, connector.id, "end", { nodeId: B, x: 0, y: 0 });
    sync(mover, attacher);
    for (const peer of [mover, attacher]) {
      expect(endOf(peer, connector.id, "end")?.nodeId).toBe(B);
      expect(fields(peer, B)?.get("y")).toBe(300);
      // Drawn at B's new place on both peers.
      const box = boxOf(peer, connector.id);
      expect((box?.y ?? 0) + (box?.h ?? 0)).toBeGreaterThan(250);
    }
    expect(projectDocToJSON(mover.doc)).toEqual(projectDocToJSON(attacher.doc));
  });

  it("reads an end attached by a peer to a node another peer deleted as a free end", () => {
    const seed = twoShapes();
    const connector = createConnector(seed, BOARD, {
      start: { nodeId: A, x: 0, y: 0 },
      end: { x: 600, y: 25 },
    });
    const [deleter, attacher] = fork(seed);
    deleteNodes(deleter, BOARD, [B]);
    setConnectorEnd(attacher, BOARD, connector.id, "end", { nodeId: B, x: 0, y: 0 });
    sync(deleter, attacher);
    for (const peer of [deleter, attacher]) {
      // The stale id stays in the document (no repair write) but the end is drawn free, where it
      // was attached.
      expect(endOf(peer, connector.id, "end")).toEqual({ nodeId: B, x: 295, y: 25 });
      expect(boxOf(peer, connector.id)).toMatchObject({ x: 105, w: 190 });
    }
    expect(projectDocToJSON(deleter.doc)).toEqual(projectDocToJSON(attacher.doc));
    // The next move of the connector writes that end as free.
    moveNodes(deleter, BOARD, [connector.id], 5, 5);
    expect(endOf(deleter, connector.id, "end")).toEqual({ x: 300, y: 30 });
  });

  it("reads both ends as free when two peers attach them to the same node", () => {
    const seed = twoShapes();
    const connector = createConnector(seed, BOARD, {
      start: { x: -200, y: 25 },
      end: { x: 600, y: 25 },
    });
    const [left, right] = fork(seed);
    setConnectorEnd(left, BOARD, connector.id, "start", { nodeId: A, x: 0, y: 0 });
    setConnectorEnd(right, BOARD, connector.id, "end", { nodeId: A, x: 0, y: 0 });
    sync(left, right);
    for (const peer of [left, right]) {
      // Both ids stay stored (no repair write); each end is drawn where its peer attached it.
      expect(endOf(peer, connector.id, "start")).toEqual({ nodeId: A, x: 105, y: 25 });
      expect(endOf(peer, connector.id, "end")).toEqual({ nodeId: A, x: -5, y: 25 });
      expect(boxOf(peer, connector.id)).toMatchObject({ x: -5, y: 25, w: 110, h: 0 });
    }
    expect(projectDocToJSON(left.doc)).toEqual(projectDocToJSON(right.doc));
    // The next move writes both ends free.
    moveNodes(left, BOARD, [connector.id], 10, 0);
    expect(endOf(left, connector.id, "start")).toEqual({ x: 115, y: 25 });
    expect(endOf(left, connector.id, "end")).toEqual({ x: 5, y: 25 });
  });

  it("keeps one end per peer when both edit different ends at once", () => {
    const seed = twoShapes();
    const connector = createConnector(seed, BOARD, {
      start: { x: 0, y: 300 },
      end: { x: 600, y: 300 },
    });
    const [left, right] = fork(seed);
    setConnectorEnd(left, BOARD, connector.id, "start", { nodeId: A, x: 0, y: 0 });
    setConnectorEnd(right, BOARD, connector.id, "end", { nodeId: B, x: 0, y: 0 });
    sync(left, right);
    for (const peer of [left, right]) {
      expect(endOf(peer, connector.id, "start")?.nodeId).toBe(A);
      expect(endOf(peer, connector.id, "end")?.nodeId).toBe(B);
    }
  });

  it("starts from an empty project without errors", () => {
    expect(readBoardNodes(emptyProject(), BOARD)).toEqual([]);
  });
});

describe("magnetic anchors", () => {
  const box = { x: 0, y: 0, w: 100, h: 50, rotation: 0 };
  it("uses the true outlines of polygons, ellipses and rounded rectangles", () => {
    const toward = { x: 100, y: 50 };
    expect(projectAnchor({ ...box, shape: "diamond" }, toward)).toEqual({ x: 0.75, y: 0.75 });
    const ellipse = { ...box, shape: "ellipse" };
    const p = projectAnchor(ellipse, toward);
    expect(p.x).toBeCloseTo(0.5 + Math.SQRT1_2 / 2);
    expect(p.y).toBeCloseTo(p.x);
    const edge = resolveAnchor(ellipse, p, 0).point;
    const { point, direction } = resolveAnchor(ellipse, p);
    expect(Math.hypot(point.x - edge.x, point.y - edge.y)).toBeCloseTo(5);
    expect(direction.y).toBeCloseTo(2 * direction.x);
    expect(resolveAnchor({ ...box, shape: "triangle" }, "right", 0).point).toEqual({
      x: 75,
      y: 25,
    });
    expect(projectAnchor({ ...box, shape: "rect", radius: 10 }, toward).x).toBeLessThan(1);
  });

  it("persists local anchors while a peer resizes and rotates the target", () => {
    const seed = twoShapes();
    const wire = createConnector(seed, BOARD, {
      start: { nodeId: A, anchor: "right", x: 0, y: 0 },
      end: { x: 200, y: 0 },
    });
    const [a, b] = fork(seed);
    setConnectorEnd(a, BOARD, wire.id, "end", {
      nodeId: B,
      anchor: { x: 0, y: 0.4 },
      x: 300,
      y: 20,
    });
    fields(b, B)?.set("w", 200);
    fields(b, B)?.set("rotation", 90);
    sync(a, b);
    for (const peer of [a, b]) {
      const ends = connectorEndsIn(nodes(peer)!.y, fields(peer, wire.id)!);
      expect(ends?.view.start.anchor).toBe("right");
      expect(ends?.view.end.anchor).toEqual({ x: 0, y: 0.4 });
      expect(ends?.end.point.x).toBeCloseTo(405);
      expect(ends?.end.point.y).toBeCloseTo(-80);
    }
  });

  it("sends a back-facing elbow outside both targets and lets the middle move", () => {
    const start = resolveAnchor(box, "left");
    const end = resolveAnchor({ ...box, x: 300 }, "right");
    const route = routeConnector("elbow", start, end);
    expect(route.points[1]!.x).toBeLessThan(-5);
    expect(route.points.at(-2)!.x).toBeGreaterThan(405);
    expect(Math.abs(route.handle!.y - 25)).toBeGreaterThan(25);
    for (let i = 1; i < route.points.length; i++) {
      const a = route.points[i - 1]!,
        b = route.points[i]!;
      expect(a.x === b.x || a.y === b.y).toBe(true);
      if (a.y === b.y && a.y > 0 && a.y < 50)
        expect(Math.max(a.x, b.x) < 0 || Math.min(a.x, b.x) > 400).toBe(true);
    }
    const moved = routeConnector("elbow", start, end, { elbow: { axis: "y", offset: 120 } });
    expect(moved.handle).toEqual({ x: 200, y: 145 });
    expect(nearestOnRoute(moved, moved.handle!).fraction).toBeCloseTo(0.5);
  });

  it("keeps terminal normals and a smooth join through the dragged bend", () => {
    const start = resolveAnchor(box, "right");
    const end = resolveAnchor({ ...box, x: 300 }, "left");
    expect(routeConnector("curved", start, end).handle!.y).toBeLessThan(25);
    const path = routeConnector("curved", start, end, { bend: { x: 0, y: 80 } });
    expect(path.handle).toEqual({ x: 200, y: 105 });
    expect(path.d).toMatch(/^M105 25 C[\d.]+ 25 .* 200 105 C.* [\d.]+ 25 295 25$/);
    expect(path.label.y).toBeCloseTo(105);
    expect(path.startTip.x).toBe(-1);
    expect(path.endTip.x).toBe(1);
    expect(routeConnector("straight", start, end, { labelPosition: 0.25 }).label.x).toBe(152.5);
  });

  it("creates and undoes a connected copy in one step", () => {
    const original = projectWith([shape(A, 0, 0)]);
    const undo = testUndo(original);
    const result = connectedCopy(original, BOARD, A, "bottom")!;
    expect(endOf(original, result.connectorId, "end")).toMatchObject({
      nodeId: result.copyId,
      anchor: "top",
    });
    undo.undo();
    expect(readBoardNodes(original, BOARD).map((item) => item.id)).toEqual([A]);
    undo.destroy();
  });
});
