import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { FrameNode, NodeId, projectDoc, type ProjectDocAccessor } from "../index";
import { readBoardNodes } from "./board-nodes";
import { moveLayer } from "./board-ops";
import { createNode, deleteNodes, duplicateNodes, groupNodes, reorderNode } from "./node-ops";
import { BOARD, frame, group, projectWith } from "./node-test-utils";
import { readZ, readZOrder } from "./z-order";

const nid = (value: string) => NodeId.parse(value);
const A = nid("frame000000a");
const B = nid("frame000000b");
const C = nid("frame000000c");
const D = nid("frame000000d");

/** A peer that records its own updates, so the test decides what reaches the others and when. */
type Peer = { project: ProjectDocAccessor; sent: Uint8Array[]; got: Map<Peer, number> };

const REMOTE = "remote";

function peer(doc: Y.Doc): Peer {
  const self: Peer = { project: projectDoc(doc), sent: [], got: new Map() };
  doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin !== REMOTE) self.sent.push(update);
  });
  return self;
}

/**
 * Peers that start from the same board, its layers stacked as `ids` (first = bottom), or with the
 * given nodes and keys.
 */
function peers(count: number, ids: readonly NodeId[], keys: Record<string, string> = {}): Peer[] {
  const seed = projectWith(ids.map((id) => frame(id)));
  const nodes = seed.boards.at(BOARD)?.record("nodes");
  for (const [id, z] of Object.entries(keys)) nodes?.at(NodeId.parse(id))?.set("z", z, "system");
  return Array.from({ length: count }, () => {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(seed.doc), REMOTE);
    return peer(doc);
  });
}

/** Delivers the updates of `from` that `to` has not received yet, up to `upTo` of them in all. */
function deliver(from: Peer, to: Peer, upTo = from.sent.length) {
  for (let index = to.got.get(from) ?? 0; index < upTo; index++) {
    const update = from.sent[index];
    if (update) Y.applyUpdate(to.project.doc, update, REMOTE);
  }
  to.got.set(from, Math.max(to.got.get(from) ?? 0, upTo));
}

function syncAll(all: readonly Peer[], reverse = false) {
  const order = reverse ? [...all].reverse() : all;
  for (const to of order) for (const from of order) if (from !== to) deliver(from, to);
}

const live = (p: Peer) => [...(p.project.boards.at(BOARD)?.record("nodes")?.ids() ?? [])].sort();

/** Every live node is listed exactly once, by the shared helper and by the selection reader. */
function expectConsistent(p: Peer) {
  const order = readZOrder(p.project, BOARD);
  expect([...order].sort()).toEqual(live(p));
  expect(new Set(order).size).toBe(order.length);
  expect(readBoardNodes(p.project, BOARD).map((node) => node.id)).toEqual(order);
}

describe.each([
  ["delivered in one order", false],
  ["delivered in the other order", true],
])("concurrent z-order edits %s", (_, reverse) => {
  it("keeps a layer that two peers reorder while updates arrive in steps (no loss)", () => {
    // Start [B, A, C, D]. P1 moves A forward; P2 sends A to the back, then to the front, and its
    // second update is late, so the two peers see different states when both bring B forward.
    const [p1, p2] = peers(2, [B, A, C, D]);
    if (!p1 || !p2) throw new Error("No peers");
    reorderNode(p1.project, BOARD, A, "forward");
    reorderNode(p2.project, BOARD, A, "back");
    reorderNode(p2.project, BOARD, A, "front");
    deliver(p2, p1, 1);
    deliver(p1, p2);
    for (const p of [p1, p2]) expectConsistent(p);
    reorderNode(p1.project, BOARD, B, "front");
    reorderNode(p2.project, BOARD, B, "front");
    for (const p of [p1, p2]) expectConsistent(p);
    syncAll([p1, p2], reverse);
    for (const p of [p1, p2]) {
      expectConsistent(p);
      expect(readZOrder(p.project, BOARD)).toContain(A);
      expect(readZOrder(p.project, BOARD).at(-1)).toBe(B);
    }
    expect(readZOrder(p1.project, BOARD)).toEqual(readZOrder(p2.project, BOARD));
  });

  it("keeps exactly one entry when both peers reorder the same layer", () => {
    const [p1, p2] = peers(2, [A, B, C]);
    if (!p1 || !p2) throw new Error("No peers");
    reorderNode(p1.project, BOARD, A, "front");
    reorderNode(p2.project, BOARD, A, "forward");
    syncAll([p1, p2], reverse);
    for (const p of [p1, p2]) {
      expectConsistent(p);
      expect(readZOrder(p.project, BOARD).filter((id) => id === A)).toHaveLength(1);
    }
    expect(readZOrder(p1.project, BOARD)).toEqual(readZOrder(p2.project, BOARD));
  });

  it("keeps exactly one entry when both peers move the same layer block", () => {
    const [p1, p2] = peers(2, [A, B, C]);
    if (!p1 || !p2) throw new Error("No peers");
    moveLayer(p1.project, BOARD, A, C, "above");
    moveLayer(p2.project, BOARD, A, B, "above");
    syncAll([p1, p2], reverse);
    for (const p of [p1, p2]) expectConsistent(p);
    expect(readZOrder(p1.project, BOARD)).toEqual(readZOrder(p2.project, BOARD));
  });

  it("leaves no dangling id when a move races a delete of the same node", () => {
    const [p1, p2] = peers(2, [A, B, C]);
    if (!p1 || !p2) throw new Error("No peers");
    reorderNode(p1.project, BOARD, A, "front");
    moveLayer(p1.project, BOARD, A, B, "below");
    deleteNodes(p2.project, BOARD, [A]);
    syncAll([p1, p2], reverse);
    for (const p of [p1, p2]) {
      expectConsistent(p);
      expect(readZOrder(p.project, BOARD)).toEqual([B, C]);
    }
  });

  it("orders nodes created concurrently on top the same way on every peer", () => {
    const [p1, p2] = peers(2, [A]);
    if (!p1 || !p2) throw new Error("No peers");
    createNode(p1.project, BOARD, frame(C));
    createNode(p2.project, BOARD, frame(B));
    syncAll([p1, p2], reverse);
    for (const p of [p1, p2]) {
      expectConsistent(p);
      expect(readZOrder(p.project, BOARD)[0]).toBe(A);
    }
    expect(readZOrder(p1.project, BOARD)).toEqual(readZOrder(p2.project, BOARD));
  });

  it("keeps a concurrent move of another layer when a move passes tied keys", () => {
    // Equal keys (data written badly): moving C between A and B re-keys B too, but never D.
    const [p1, p2] = peers(2, [A, B, C, D], { [A]: "a", [B]: "a", [C]: "b", [D]: "c" });
    if (!p1 || !p2) throw new Error("No peers");
    moveLayer(p1.project, BOARD, C, B, "below");
    expect(readZOrder(p1.project, BOARD)).toEqual([A, C, B, D]);
    reorderNode(p2.project, BOARD, D, "back");
    syncAll([p1, p2], reverse);
    for (const p of [p1, p2]) {
      expectConsistent(p);
      expect(readZOrder(p.project, BOARD)).toEqual([D, A, C, B]);
    }
  });

  it("keeps two groups dragged into the same gap by two peers contiguous", () => {
    const G1 = nid("group0000001");
    const G2 = nid("group0000002");
    const C1 = nid("frame0000001");
    const C2 = nid("frame0000002");
    const seed = projectWith([
      frame(A),
      group(G1),
      frame(C1, { parentId: G1 }),
      group(G2),
      frame(C2, { parentId: G2 }),
      frame(B),
    ]);
    const [p1, p2] = [0, 1].map(() => {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(seed.doc), REMOTE);
      return peer(doc);
    });
    if (!p1 || !p2) throw new Error("No peers");
    expect(readZOrder(p1.project, BOARD)).toEqual([A, G1, C1, G2, C2, B]);
    // Both blocks go into the gap between B and the top.
    expect(moveLayer(p1.project, BOARD, G1, B, "above")).toBe(true);
    expect(moveLayer(p2.project, BOARD, G2, B, "above")).toBe(true);
    syncAll([p1, p2], reverse);
    for (const p of [p1, p2]) {
      expectConsistent(p);
      const order = readZOrder(p.project, BOARD);
      expect(order.slice(0, 2)).toEqual([A, B]);
      expect([order.slice(2, 4), order.slice(4)]).toContainEqual([G1, C1]);
      expect([order.slice(2, 4), order.slice(4)]).toContainEqual([G2, C2]);
    }
    expect(readZOrder(p1.project, BOARD)).toEqual(readZOrder(p2.project, BOARD));
  });
});

describe("z-order under random concurrent edits", () => {
  it("never loses or repeats a live node, at every step, and converges", () => {
    // A small deterministic generator, so a failure reproduces.
    let seed = 7;
    const random = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };
    const ids = Array.from({ length: 6 }, (_, index) => nid(`frame00000${index}0`));
    const all = peers(3, ids);
    const moves = ["forward", "backward", "front", "back"] as const;
    for (let step = 0; step < 300; step++) {
      const p = all[random(all.length)];
      if (!p) continue;
      const order = readZOrder(p.project, BOARD);
      const target = order[random(Math.max(order.length, 1))];
      const action = random(10);
      if (target === undefined || action === 0) {
        createNode(p.project, BOARD, frame(`framez${String(step).padStart(6, "0")}`));
      } else if (action === 1 && order.length > 3) {
        deleteNodes(p.project, BOARD, [target]);
      } else if (action < 6) {
        reorderNode(p.project, BOARD, target, moves[random(moves.length)] ?? "front");
      } else if (action < 9) {
        const other = order[random(order.length)];
        if (other !== undefined)
          moveLayer(p.project, BOARD, target, other, random(2) ? "above" : "below");
      } else {
        // Partial delivery: some of one peer's updates reach another.
        const from = all[random(all.length)];
        if (from && from !== p) deliver(from, p, random(from.sent.length + 1));
      }
      for (const each of all) expectConsistent(each);
    }
    syncAll(all);
    for (const each of all) expectConsistent(each);
    const [first, ...rest] = all.map((each) => readZOrder(each.project, BOARD));
    for (const order of rest) expect(order).toEqual(first);
  });
});

describe("z-order writes", () => {
  it("moves a node by writing only its own key", () => {
    const project = projectWith([frame(A), frame(B), frame(C)]);
    const before = [B, C].map((id) => readZ(project, BOARD, id));
    reorderNode(project, BOARD, A, "forward");
    expect(readZOrder(project, BOARD)).toEqual([B, A, C]);
    expect([B, C].map((id) => readZ(project, BOARD, id))).toEqual(before);
  });

  it("puts copies on top and a new group right below its lowest member", () => {
    const project = projectWith([frame(A), frame(B), frame(C)]);
    const [copy] = duplicateNodes(project, BOARD, [A]);
    expect(readZOrder(project, BOARD)).toEqual([A, B, C, copy]);
    const groupId = groupNodes(project, BOARD, [B, C]);
    expect(readZOrder(project, BOARD)).toEqual([A, groupId, B, C, copy]);
  });

  it("sorts nodes without a valid key below the others", () => {
    const project = projectWith([frame(A), frame(B)]);
    project.boards.at(BOARD)?.record("nodes")?.at(B)?.y.set("z", Number.NaN);
    expect(readZOrder(project, BOARD)).toEqual([B, A]);
    reorderNode(project, BOARD, B, "front");
    expect(readZOrder(project, BOARD)).toEqual([A, B]);
  });

  it("reads a node with an invalid key as a valid node without one, writing nothing", () => {
    const project = projectWith([frame(A), frame(B)]);
    const source = project.boards.at(BOARD)?.record("nodes")?.at(B)?.y;
    source?.set("z", Number.NaN);
    let writes = 0;
    project.doc.on("update", () => {
      writes += 1;
    });
    const parsed = FrameNode.safeParse(source?.toJSON());
    expect(parsed.success).toBe(true);
    expect(parsed.data?.z).toBeUndefined();
    expect(project.boards.at(BOARD)?.record("nodes")?.get(B)?.id).toBe(B);
    expect(readZOrder(project, BOARD)).toEqual([B, A]);
    expect(writes).toBe(0);
    // Duplicating it copies it (on top) instead of skipping it.
    const [copy] = duplicateNodes(project, BOARD, [B]);
    expect(copy).toBeDefined();
    expect(readZOrder(project, BOARD)).toEqual([B, A, copy]);
  });
});
