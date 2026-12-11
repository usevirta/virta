import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { addPage, DocId, NodeId, PageId, projectDoc, Vid, type ProjectDocAccessor } from "../index";
import {
  createFlow,
  createSnapshot,
  deleteFlow,
  flowOrphanProvider,
  snapshotOrphanProvider,
  updateFlow,
} from "../ops";
import { BOARD, frame, projectWith } from "../ops/node-test-utils";
import { createOrphanRegistry, findOrphanedRefs, type OrphanSources } from "./orphans";

const PAGE = PageId.parse("page00000001");
const A = NodeId.parse("frame0000001");
const B = NodeId.parse("frame0000002");
const LOST = Vid.parse("a1b2c3d4");
const KEPT = Vid.parse("e5f6a7b8");

function setup() {
  const project = projectWith([frame(A, { pageId: PAGE }), frame(B, { x: 600 })]);
  addPage(
    project,
    {
      id: PAGE,
      name: "Home",
      sourceDocId: DocId.parse("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"),
      meta: { tags: [] },
      attachments: [],
      datasets: {},
      kind: "screen",
      deterministic: true,
    },
    "system",
  );
  const flowId = createFlow(project, BOARD, {
    from: { frameId: A, vid: LOST },
    to: { frameId: B },
  });
  const snapshot = createSnapshot(project, {
    pageId: PAGE,
    name: "Filled",
    actions: [
      { t: "click", target: { vid: KEPT } },
      { t: "type", target: { vid: LOST }, text: "Ada" },
      // Recorded on an element without vid: never an orphaned reference.
      { t: "click", target: { fallback: { css: "#later" } } },
    ],
  });
  if (!flowId || !snapshot) throw new Error("fixtures not created");
  return { project, flowId, snapshotId: snapshot.id };
}

function sources(project: ProjectDocAccessor): OrphanSources {
  const registry = createOrphanRegistry();
  registry.register(snapshotOrphanProvider);
  registry.register(flowOrphanProvider);
  return { project, registry };
}

describe("findOrphanedRefs", () => {
  it("aggregates every provider in a stable order", () => {
    const { project, flowId, snapshotId } = setup();
    expect(findOrphanedRefs(PAGE, new Set([LOST]), sources(project))).toEqual([
      { kind: "flow", id: flowId, vid: LOST, boardId: BOARD },
      { kind: "snapshot-action", id: snapshotId, vid: LOST, actionIndex: 1 },
    ]);
    expect(findOrphanedRefs(PAGE, new Set(), sources(project))).toEqual([]);
  });

  it("drops a reference reported twice", () => {
    const { project, flowId } = setup();
    const { registry } = sources(project);
    registry.register({ ...flowOrphanProvider });
    const refs = findOrphanedRefs(PAGE, new Set([LOST]), { project, registry });
    expect(refs.filter((ref) => ref.id === flowId)).toHaveLength(1);
  });

  it("gives two peers the same references after concurrent fixes", () => {
    const { project: base, flowId } = setup();
    const start = Y.encodeStateAsUpdate(base.doc);
    const peer = () => {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, start);
      return projectDoc(doc);
    };
    const a = peer();
    const b = peer();
    // One peer points the flow at a kept element, the other deletes it: delete wins either way.
    updateFlow(a, BOARD, flowId, { from: { frameId: A, vid: KEPT } });
    deleteFlow(b, BOARD, flowId);
    createFlow(b, BOARD, { from: { frameId: A, vid: LOST }, to: { frameId: B } });
    const updateA = Y.encodeStateAsUpdate(a.doc);
    const updateB = Y.encodeStateAsUpdate(b.doc);
    Y.applyUpdate(a.doc, updateB);
    Y.applyUpdate(b.doc, updateA);
    const lost = new Set([LOST]);
    const fromA = findOrphanedRefs(PAGE, lost, sources(a));
    expect(fromA).toEqual(findOrphanedRefs(PAGE, lost, sources(b)));
    expect(fromA.map((ref) => ref.kind)).toEqual(["flow", "snapshot-action"]);
    expect(fromA.some((ref) => ref.id === flowId)).toBe(false);
  });

  it("notifies subscribers of provider changes and of registrations", () => {
    const { project, flowId } = setup();
    const registry = createOrphanRegistry();
    registry.register(flowOrphanProvider);
    let calls = 0;
    const stop = registry.subscribe(project, () => {
      calls++;
    });
    deleteFlow(project, BOARD, flowId);
    expect(calls).toBeGreaterThan(0);
    calls = 0;
    const remove = registry.register(snapshotOrphanProvider);
    expect(calls).toBe(1);
    createSnapshot(project, { pageId: PAGE, name: "Later" });
    expect(calls).toBeGreaterThan(1);
    remove();
    stop();
    calls = 0;
    createFlow(project, BOARD, { from: { frameId: A, vid: LOST }, to: { frameId: B } });
    expect(calls).toBe(0);
  });
});
