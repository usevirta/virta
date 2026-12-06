import { NodeId, type Node } from "@virta/schema";
import { moveNodes, setConnectorEnd, setWhiteboardFields } from "@virta/schema/ops";
import { BOARD, projectWith } from "@virta/schema/ops/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import { gesturePreview } from "../nodes/node-preview";
import { connectorDraft } from "./connector-draft";
import { createDrawingStore, drawConnector } from "./nodes/Connector";
import type * as Y from "yjs";

const COUNT = 300;
const stickyId = (n: number) => NodeId.parse(`sticky${String(n).padStart(6, "0")}`);
const wireId = (n: number) => NodeId.parse(`wire${String(n).padStart(8, "0")}`);

const sticky = (id: NodeId, x: number, y: number): Node => ({
  id,
  type: "sticky",
  x,
  y,
  w: 100,
  h: 100,
  rotation: 0,
  locked: false,
  text: "",
  color: "yellow",
});

/** Connector n links sticky n to sticky n + 1: every sticky but the ends holds two connectors. */
const wire = (n: number): Node => ({
  id: wireId(n),
  type: "connector",
  x: 0,
  y: 0,
  w: 0,
  h: 0,
  rotation: 0,
  locked: false,
  start: { nodeId: stickyId(n), x: 0, y: 0 },
  end: { nodeId: stickyId(n + 1), x: 0, y: 0 },
  style: "curved",
  startCap: "none",
  endCap: "arrow",
  label: "",
  stroke: "#4B5563",
  dashed: false,
});

/** A board of 300 connected stickies, one store per connector, each subscribed like a mounted one. */
function board() {
  const project = projectWith([
    ...Array.from({ length: COUNT + 1 }, (_, n) => sticky(stickyId(n), n * 200, (n % 7) * 150)),
    sticky(stickyId(COUNT + 1), 0, 5000),
    ...Array.from({ length: COUNT }, (_, n) => wire(n)),
  ]);
  const nodes = project.boards.at(BOARD)?.record("nodes");
  if (!nodes) throw new Error("no board");
  const draws = new Map<string, number>();
  const wakes = new Map<string, number>();
  const counted: typeof drawConnector = (id, ...rest) => {
    draws.set(id, (draws.get(id) ?? 0) + 1);
    return drawConnector(id, ...rest);
  };
  const stops = Array.from({ length: COUNT }, (_, n) => {
    const id = wireId(n);
    const connector = nodes.at(id)?.y as Y.Map<unknown>;
    const store = createDrawingStore(id, connector, nodes.y, counted);
    store.read();
    const stop = store.subscribe(() => {
      wakes.set(id, (wakes.get(id) ?? 0) + 1);
      // A mounted connector reads its drawing again when woken.
      store.read();
    });
    return stop;
  });
  const reset = () => {
    draws.clear();
    wakes.clear();
  };
  reset();
  return { project, nodes, draws, wakes, reset, stop: () => stops.forEach((stop) => stop()) };
}

const total = (counts: Map<string, number>) => [...counts.values()].reduce((a, b) => a + b, 0);

afterEach(() => {
  gesturePreview.set(null);
  connectorDraft.set(null);
});

describe("connector redraws on a board of 300 connectors", () => {
  it("redraws only the connectors attached to a node that moved", () => {
    const { project, draws, wakes, stop } = board();
    moveNodes(project, BOARD, [stickyId(10)], 40, 0);
    expect([...wakes.keys()].sort()).toEqual([wireId(9), wireId(10)].sort());
    expect(total(draws)).toBe(2);
    stop();
  });

  it("redraws nothing for a change to a node no connector is attached to", () => {
    const { project, draws, wakes, stop } = board();
    setWhiteboardFields(project, BOARD, stickyId(COUNT + 1), { color: "pink" });
    moveNodes(project, BOARD, [stickyId(COUNT + 1)], 10, 10);
    expect(total(wakes)).toBe(0);
    expect(total(draws)).toBe(0);
    stop();
  });

  it("reroutes only the connectors hanging off the dragged nodes, on every pointer move", () => {
    const { draws, wakes, reset, stop } = board();
    const box = { x: 1000, y: 0, w: 100, h: 100, rotation: 0 };
    const from = new Map([[stickyId(5), box]]);
    for (let step = 1; step <= 50; step++) {
      gesturePreview.set({ from, to: new Map([[stickyId(5), { ...box, y: step * 4 }]]) });
    }
    expect([...draws.keys()].sort()).toEqual([wireId(4), wireId(5)].sort());
    expect(total(draws)).toBe(100);
    reset();
    gesturePreview.set(null);
    expect(total(wakes)).toBe(2);
    stop();
  });

  it("redraws only the connector whose end is dragged", () => {
    const { draws, stop } = board();
    for (let step = 0; step < 20; step++) {
      connectorDraft.set({ id: wireId(100), which: "end", end: { x: step, y: step } });
    }
    connectorDraft.set(null);
    expect([...draws.keys()]).toEqual([wireId(100)]);
    expect(total(draws)).toBe(21);
    stop();
  });

  it("re-files a connector when an end is attached elsewhere", () => {
    const { draws, reset, stop, project } = board();
    setConnectorEnd(project, BOARD, wireId(0), "end", { nodeId: stickyId(COUNT + 1), x: 0, y: 0 });
    reset();
    moveNodes(project, BOARD, [stickyId(1)], 10, 0);
    // Connector 0 left sticky 1: only connector 1 is still attached to it.
    expect([...draws.keys()]).toEqual([wireId(1)]);
    reset();
    moveNodes(project, BOARD, [stickyId(COUNT + 1)], 10, 0);
    expect([...draws.keys()]).toEqual([wireId(0)]);
    stop();
  });
});
