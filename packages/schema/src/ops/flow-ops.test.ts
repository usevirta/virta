import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  NodeId,
  PageId,
  projectDoc,
  projectDocToJSON,
  Vid,
  type FlowId,
  type ProjectDocAccessor,
} from "../index";
import { createOrphanRegistry } from "../vid/orphans";
import {
  createFlow,
  createStartingPoint,
  deleteFlow,
  deleteStartingPoint,
  FLOW_DEFAULTS,
  flowOrphanProvider,
  nodeDeletionImpact,
  readFlow,
  readFlows,
  readStartingPoints,
  renameStartingPoint,
  reorderStartingPoint,
  setStartingPointDescription,
  updateFlow,
} from "./flow-ops";
import { deleteNodes } from "./node-ops";
import { BOARD, frame, group, projectWith, testUndo } from "./node-test-utils";

const id = (value: string) => NodeId.parse(value);
const VID = Vid.parse("a1b2c3d4");
const OTHER_VID = Vid.parse("e5f6a7b8");
const A = id("frame0000001");
const B = id("frame0000002");
const C = id("frame0000003");

function setup(): ProjectDocAccessor {
  return projectWith([frame(A), frame(B, { x: 600 }), frame(C, { x: 1200 })]);
}

function link(project: ProjectDocAccessor, from: NodeId, to: NodeId, vid = VID): FlowId {
  const flowId = createFlow(project, BOARD, { from: { frameId: from, vid }, to: { frameId: to } });
  if (flowId === null) throw new Error("flow not created");
  return flowId;
}

const startNames = (project: ProjectDocAccessor) =>
  readStartingPoints(project, BOARD).map((start) => start.name);

describe("flows", () => {
  it("creates a flow with the defaults and validates the source frame", () => {
    const project = setup();
    const flowId = link(project, A, B);
    expect(readFlow(project, BOARD, flowId)).toEqual({
      id: flowId,
      from: { frameId: A, vid: VID },
      to: { frameId: B },
      ...FLOW_DEFAULTS,
    });
    expect(
      createFlow(project, BOARD, {
        from: { frameId: id("missing00001"), vid: VID },
        to: { frameId: B },
      }),
    ).toBeNull();
    expect(
      createFlow(project, BOARD, {
        from: { frameId: A, vid: VID },
        to: { frameId: B },
        durationMs: -1,
      }),
    ).toBeNull();
    expect(readFlows(project, BOARD)).toHaveLength(1);
  });

  it("writes only the changed fields and rejects invalid updates", () => {
    const project = setup();
    const flowId = link(project, A, B);
    const entry = project.boards.at(BOARD)?.record("flows")?.at(flowId)?.y;
    const written: string[] = [];
    entry?.observe((event) => written.push(...event.keysChanged));
    expect(updateFlow(project, BOARD, flowId, { trigger: "hover", animation: "smart" })).toBe(true);
    expect(written).toEqual(["trigger"]);
    expect(updateFlow(project, BOARD, flowId, { durationMs: -5 })).toBe(false);
    expect(updateFlow(project, BOARD, flowId, { to: { action: "back" } })).toBe(true);
    expect(readFlow(project, BOARD, flowId)).toMatchObject({
      trigger: "hover",
      to: { action: "back" },
    });
    expect(deleteFlow(project, BOARD, flowId)).toBe(true);
    expect(deleteFlow(project, BOARD, flowId)).toBe(false);
    expect(updateFlow(project, BOARD, flowId, { trigger: "click" })).toBe(false);
  });

  it("skips invalid stored flows on read without removing them", () => {
    const project = setup();
    link(project, A, B);
    project.boards
      .at(BOARD)
      ?.record("flows")
      ?.y.set("brokenflow01", new Y.Map([["id", "brokenflow01"]]));
    expect(readFlows(project, BOARD)).toHaveLength(1);
    expect(project.boards.at(BOARD)?.record("flows")?.size).toBe(2);
  });
});

describe("starting points", () => {
  it("creates, renames, describes and deletes starting points; a board can have several", () => {
    const project = setup();
    const first = createStartingPoint(project, BOARD, { frameId: A });
    const second = createStartingPoint(project, BOARD, {
      frameId: B,
      name: "  Checkout  ",
      description: "Card payment",
    });
    expect(createStartingPoint(project, BOARD, { frameId: id("missing00001") })).toBeNull();
    if (!first || !second) throw new Error("starting points not created");
    expect(readStartingPoints(project, BOARD)).toEqual([
      { id: first, name: "Flow 1", frameId: A, order: 0 },
      { id: second, name: "Checkout", frameId: B, order: 1, description: "Card payment" },
    ]);

    expect(renameStartingPoint(project, BOARD, first, "Onboarding")).toBe(true);
    expect(renameStartingPoint(project, BOARD, first, "   ")).toBe(false);
    expect(setStartingPointDescription(project, BOARD, first, "New users")).toBe(true);
    expect(setStartingPointDescription(project, BOARD, second, " ")).toBe(true);
    expect(readStartingPoints(project, BOARD)).toEqual([
      { id: first, name: "Onboarding", frameId: A, order: 0, description: "New users" },
      { id: second, name: "Checkout", frameId: B, order: 1 },
    ]);

    expect(deleteStartingPoint(project, BOARD, first)).toBe(true);
    expect(deleteStartingPoint(project, BOARD, first)).toBe(false);
    expect(startNames(project)).toEqual(["Checkout"]);
  });

  it("reorders by writing only the moved entry, renumbering when the gap is exhausted", () => {
    const project = setup();
    const ids = [A, B, C].map((frameId) => createStartingPoint(project, BOARD, { frameId }));
    const [one, two, three] = ids;
    if (!one || !two || !three) throw new Error("starting points not created");
    expect(reorderStartingPoint(project, BOARD, three, 0)).toBe(true);
    expect(startNames(project)).toEqual(["Flow 3", "Flow 1", "Flow 2"]);
    expect(reorderStartingPoint(project, BOARD, three, 0)).toBe(false);
    for (let i = 0; i < 60; i++) {
      reorderStartingPoint(project, BOARD, i % 2 === 0 ? two : one, 1);
    }
    expect(new Set(startNames(project)).size).toBe(3);
    expect(reorderStartingPoint(project, BOARD, one, 99)).toBe(true);
    expect(startNames(project).at(-1)).toBe("Flow 1");
  });

  it("sorts entries without an order (older documents) first, by id", () => {
    const project = setup();
    const starts = project.boards.at(BOARD)?.y;
    const legacy = (startId: string, name: string, frameId: string) =>
      new Y.Map<unknown>([
        ["id", startId],
        ["name", name],
        ["frameId", frameId],
      ]);
    const map = starts?.get("startingPoints") as Y.Map<unknown>;
    map.set("startb000001", legacy("startb000001", "B", B));
    map.set("starta000001", legacy("starta000001", "A", C));
    const created = createStartingPoint(project, BOARD, { frameId: A, name: "New" });
    if (!created) throw new Error("starting point not created");
    expect(startNames(project)).toEqual(["A", "B", "New"]);
    expect(reorderStartingPoint(project, BOARD, created, 0)).toBe(true);
    expect(startNames(project)).toEqual(["New", "A", "B"]);
  });
});

describe("frame deletion", () => {
  function linked() {
    const project = setup();
    const out = link(project, A, B);
    const into = link(project, C, A);
    const kept = link(project, B, C);
    const start = createStartingPoint(project, BOARD, { frameId: A, name: "Main" });
    const other = createStartingPoint(project, BOARD, { frameId: C, name: "Other" });
    return { project, out, into, kept, start, other };
  }

  it("reports the incoming and outgoing flows and the starting points it takes along", () => {
    const { project, out, into, start } = linked();
    const impact = nodeDeletionImpact(project, BOARD, [A]);
    expect(impact.nodes).toEqual([A]);
    expect(impact.flows.map((flow) => flow.id).sort()).toEqual([out, into].sort());
    expect(impact.startingPoints.map((entry) => entry.id)).toEqual([start]);
    project.boards.at(BOARD)?.record("nodes")?.at(A)?.set("locked", true, "system");
    expect(nodeDeletionImpact(project, BOARD, [A])).toEqual({
      nodes: [],
      flows: [],
      startingPoints: [],
    });
  });

  it("cascades to flows in both directions and starting points; one undo restores all", () => {
    const { project, kept, other } = linked();
    const before = projectDocToJSON(project.doc).boards[BOARD];
    const undo = testUndo(project);
    expect(deleteNodes(project, BOARD, [A])).toEqual([A]);
    expect(readFlows(project, BOARD).map((flow) => flow.id)).toEqual([kept]);
    expect(readStartingPoints(project, BOARD).map((start) => start.id)).toEqual([other]);
    expect(undo.undo()).toBe(true);
    expect(projectDocToJSON(project.doc).boards[BOARD]).toEqual(before);
    expect(undo.canUndo()).toBe(false);
    undo.destroy();
  });

  it("cascades from a deleted parent to the frames inside it", () => {
    const project = projectWith([
      group("group0000001"),
      frame(A, { parentId: id("group0000001") }),
      frame(B),
    ]);
    link(project, B, A);
    expect(nodeDeletionImpact(project, BOARD, [id("group0000001")]).flows).toHaveLength(1);
    deleteNodes(project, BOARD, [id("group0000001")]);
    expect(readFlows(project, BOARD)).toEqual([]);
  });
});

/**
 * Two disconnected peers starting from the same state: each runs its edit, then their updates are
 * merged in both orders; both merges must agree.
 */
function concurrently(
  base: ProjectDocAccessor,
  editA: (project: ProjectDocAccessor) => void,
  editB: (project: ProjectDocAccessor) => void,
) {
  const start = Y.encodeStateAsUpdate(base.doc);
  const peer = () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, start);
    return projectDoc(doc);
  };
  const a = peer();
  const b = peer();
  editA(a);
  editB(b);
  const updateA = Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(base.doc));
  const updateB = Y.encodeStateAsUpdate(b.doc, Y.encodeStateVector(base.doc));
  const ab = peer();
  Y.applyUpdate(ab.doc, updateA);
  Y.applyUpdate(ab.doc, updateB);
  const ba = peer();
  Y.applyUpdate(ba.doc, updateB);
  Y.applyUpdate(ba.doc, updateA);
  expect(projectDocToJSON(ab.doc)).toEqual(projectDocToJSON(ba.doc));
  return [ab, ba] as const;
}

describe("concurrent edits", () => {
  it("merges edits of different fields of the same flow", () => {
    const base = setup();
    const flowId = link(base, A, B);
    for (const merged of concurrently(
      base,
      (peer) => updateFlow(peer, BOARD, flowId, { trigger: "hover" }),
      (peer) => updateFlow(peer, BOARD, flowId, { animation: "dissolve", durationMs: 500 }),
    )) {
      expect(readFlow(merged, BOARD, flowId)).toMatchObject({
        trigger: "hover",
        animation: "dissolve",
        durationMs: 500,
      });
    }
  });

  it("keeps flows and starting points created at the same time", () => {
    const base = setup();
    for (const merged of concurrently(
      base,
      (peer) => {
        link(peer, A, B);
        createStartingPoint(peer, BOARD, { frameId: A, name: "From A" });
      },
      (peer) => {
        link(peer, B, C);
        createStartingPoint(peer, BOARD, { frameId: B, name: "From B" });
      },
    )) {
      expect(readFlows(merged, BOARD)).toHaveLength(2);
      expect(startNames(merged).sort()).toEqual(["From A", "From B"]);
    }
  });

  it("keeps both moves when two peers reorder different starting points", () => {
    const base = setup();
    const ids = ["One", "Two", "Three", "Four"].map((name, index) =>
      createStartingPoint(base, BOARD, { frameId: [A, B, C, A][index] ?? A, name }),
    );
    const [one, , , four] = ids;
    if (!one || !four) throw new Error("starting points not created");
    for (const merged of concurrently(
      base,
      (peer) => reorderStartingPoint(peer, BOARD, four, 0),
      (peer) => reorderStartingPoint(peer, BOARD, one, 3),
    )) {
      expect(startNames(merged)).toEqual(["Four", "Two", "Three", "One"]);
    }
  });

  it("merges a rename with a concurrent description edit of the same starting point", () => {
    const base = setup();
    const start = createStartingPoint(base, BOARD, { frameId: A });
    if (!start) throw new Error("starting point not created");
    for (const merged of concurrently(
      base,
      (peer) => renameStartingPoint(peer, BOARD, start, "Signup"),
      (peer) => setStartingPointDescription(peer, BOARD, start, "New users"),
    )) {
      expect(readStartingPoints(merged, BOARD)).toMatchObject([
        { name: "Signup", description: "New users" },
      ]);
    }
  });

  it("keeps a flow created while its target frame is deleted elsewhere, for the user to fix", () => {
    const base = setup();
    for (const merged of concurrently(
      base,
      (peer) => link(peer, A, B),
      (peer) => deleteNodes(peer, BOARD, [B]),
    )) {
      expect(readFlows(merged, BOARD)).toHaveLength(1);
      expect(merged.boards.at(BOARD)?.record("nodes")?.has(B)).toBe(false);
    }
  });
});

describe("orphaned references", () => {
  it("reports flows whose source element was lost from a frame of the page", () => {
    const project = projectWith([
      frame(A, { pageId: PageId.parse("page00000001") }),
      frame(B, { pageId: PageId.parse("page00000002") }),
    ]);
    const lost = link(project, A, B, VID);
    link(project, A, B, OTHER_VID);
    link(project, B, A, VID);
    const refs = flowOrphanProvider.find({
      project,
      pageId: "page00000001",
      lostVids: new Set([VID]),
    });
    expect(refs).toEqual([{ kind: "flow", id: lost, vid: VID, boardId: BOARD }]);
  });

  it("aggregates the references of every registered provider", () => {
    const project = setup();
    const flowId = link(project, A, B);
    const registry = createOrphanRegistry();
    registry.register(flowOrphanProvider);
    const remove = registry.register({
      kind: "snapshot-action",
      find: ({ lostVids }) =>
        [...lostVids].map((vid) => ({ kind: "snapshot-action", id: "s1", vid })),
    });
    const query = { project, pageId: "page00000001", lostVids: new Set<string>([VID]) };
    expect(registry.find(query)).toEqual([
      { kind: "flow", id: flowId, vid: VID, boardId: BOARD },
      { kind: "snapshot-action", id: "s1", vid: VID },
    ]);
    remove();
    expect(registry.find(query).map((ref) => ref.kind)).toEqual(["flow"]);
    expect(registry.find({ ...query, lostVids: new Set() })).toEqual([]);
  });
});
