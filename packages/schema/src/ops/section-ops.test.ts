import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { NodeId, projectDoc, projectDocToJSON, type Node, type ProjectDocAccessor } from "../index";
import { readBoardNodes } from "./board-nodes";
import { deleteNodes, groupNodes, moveNodes, ungroupNodes } from "./node-ops";
import { BOARD, frame, projectWith, testUndo } from "./node-test-utils";
import { adoptIntoSections, createSection, sectionColorOf } from "./section-ops";
import { setWhiteboardFields } from "./whiteboard-ops";
import { readZOrder } from "./z-order";

const id = (value: string) => NodeId.parse(value);
const S1 = id("sticky000001");
const S2 = id("sticky000002");
const S3 = id("sticky000003");

const sticky = (nodeId: NodeId, x: number, y: number, patch: Partial<Node> = {}): Node =>
  ({
    id: nodeId,
    type: "sticky",
    x,
    y,
    w: 100,
    h: 100,
    rotation: 0,
    locked: false,
    text: "",
    color: "yellow",
    ...patch,
  }) as Node;

const section = (nodeId: NodeId, x: number, y: number, w: number, h: number): Node => ({
  id: nodeId,
  type: "section",
  x,
  y,
  w,
  h,
  rotation: 0,
  locked: false,
  name: "Ideas",
  fill: "yellow",
  role: "default",
});

const nodes = (project: ProjectDocAccessor) => project.boards.at(BOARD)?.record("nodes");
const fields = (project: ProjectDocAccessor, nodeId: string) =>
  nodes(project)?.get(nodeId as NodeId) as Record<string, unknown> | undefined;
const parentOf = (project: ProjectDocAccessor, nodeId: string) => fields(project, nodeId)?.parentId;
const at = (project: ProjectDocAccessor, nodeId: string) => {
  const node = fields(project, nodeId);
  return { x: node?.x, y: node?.y };
};
const boxOf = (project: ProjectDocAccessor, nodeId: string) =>
  readBoardNodes(project, BOARD).find((node) => node.id === nodeId)?.box;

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

describe("sections", () => {
  it("adopts the top-level nodes it covers and stacks right below them, in one step", () => {
    const project = projectWith([
      sticky(S1, 10, 10),
      sticky(S2, 500, 500),
      sticky(S3, 200, 10),
      sticky(id("sticky000004"), 150, 150, { locked: true }),
    ]);
    const undo = testUndo(project);
    const created = createSection(project, BOARD, { x: 0, y: 0, w: 400, h: 300, name: "Ideas" });
    expect(created).toMatchObject({
      type: "section",
      name: "Ideas",
      fill: "green",
      role: "default",
    });
    expect(parentOf(project, S1)).toBe(created.id);
    expect(parentOf(project, S3)).toBe(created.id);
    expect(parentOf(project, S2)).toBeUndefined();
    expect(parentOf(project, "sticky000004")).toBeUndefined();
    // The section and its children form one block where the lowest child was.
    expect(readZOrder(project, BOARD)).toEqual([created.id, S1, S3, S2, "sticky000004"]);
    undo.undo();
    expect(fields(project, created.id)).toBeUndefined();
    expect(parentOf(project, S1)).toBeUndefined();
    undo.destroy();
  });

  it("goes on top when it covers nothing", () => {
    const project = projectWith([sticky(S1, 10, 10)]);
    const created = createSection(project, BOARD, { x: 500, y: 0, w: 400, h: 300, name: "Empty" });
    expect(readZOrder(project, BOARD)).toEqual([S1, created.id]);
  });

  it("reparents nodes dropped in and out by their center, smallest section first", () => {
    const outer = id("section00001");
    const inner = id("section00002");
    const project = projectWith([
      section(outer, 0, 0, 1000, 1000),
      section(inner, 100, 100, 300, 300),
      sticky(S1, 2000, 0),
      sticky(S2, 600, 600, { parentId: outer }),
    ]);
    moveNodes(project, BOARD, [S1], -1800, 200);
    expect(adoptIntoSections(project, BOARD, [S1])).toEqual([S1]);
    expect(parentOf(project, S1)).toBe(inner);
    expect(at(project, S1)).toEqual({ x: 200, y: 200 });
    moveNodes(project, BOARD, [S2], 2000, 0);
    expect(adoptIntoSections(project, BOARD, [S2])).toEqual([S2]);
    expect(parentOf(project, S2)).toBeUndefined();
    // Nothing changes for a node that stays where it is.
    expect(adoptIntoSections(project, BOARD, [S1])).toEqual([]);
  });

  it("stacks a node dropped in from below on top of the section and its children", () => {
    const area = id("section00001");
    const project = projectWith([
      sticky(S1, 50, 50),
      section(area, 0, 0, 500, 500),
      sticky(S2, 300, 300, { parentId: area }),
    ]);
    adoptIntoSections(project, BOARD, [S1]);
    expect(readZOrder(project, BOARD)).toEqual([area, S2, S1]);
  });

  it("leaves members of a group, connectors and sections where they are", () => {
    const area = id("section00001");
    const project = projectWith([
      section(area, 0, 0, 500, 500),
      section(id("section00002"), 300, 300, 100, 100),
      sticky(S1, 50, 50),
      sticky(S2, 60, 60),
    ]);
    const group = groupNodes(project, BOARD, [S1, S2]) ?? "";
    expect(adoptIntoSections(project, BOARD, [S1, id("section00002")])).toEqual([]);
    expect(adoptIntoSections(project, BOARD, [group as NodeId])).toEqual([group]);
    expect(parentOf(project, group)).toBe(area);
    expect(parentOf(project, S1)).toBe(group);
  });

  it("moves its children with it", () => {
    const area = id("section00001");
    const project = projectWith([
      section(area, 0, 0, 500, 500),
      sticky(S1, 50, 50, { parentId: area }),
      sticky(S2, 900, 900),
    ]);
    moveNodes(project, BOARD, [area], 100, 40);
    expect(at(project, area)).toEqual({ x: 100, y: 40 });
    expect(at(project, S1)).toEqual({ x: 150, y: 90 });
    expect(at(project, S2)).toEqual({ x: 900, y: 900 });
  });

  it("takes a palette fill and reads a bad one as the default", () => {
    const area = id("section00001");
    const project = projectWith([section(area, 0, 0, 10, 10)]);
    expect(setWhiteboardFields(project, BOARD, area, { fill: "violet" })).toBe(true);
    expect(setWhiteboardFields(project, BOARD, area, { fill: "#FF0000" })).toBe(false);
    expect(fields(project, area)?.fill).toBe("violet");
    expect(sectionColorOf("#FF0000")).toBe("green");
  });

  it("merges a drop into a section with a peer moving that section", () => {
    const area = id("section00001");
    const seed = projectWith([
      section(area, 0, 0, 500, 500),
      sticky(S1, 50, 50, { parentId: area }),
    ]);
    seed.boards
      .at(BOARD)
      ?.record("nodes")
      ?.set(S2, { ...sticky(S2, 900, 100), z: "zz" }, "system");
    const [dropper, mover] = fork(seed);
    moveNodes(dropper, BOARD, [S2], -700, 0);
    adoptIntoSections(dropper, BOARD, [S2]);
    moveNodes(mover, BOARD, [area], 0, 1000);
    sync(dropper, mover);
    for (const peer of [dropper, mover]) {
      expect(parentOf(peer, S2)).toBe(area);
      expect(at(peer, area)).toEqual({ x: 0, y: 1000 });
      expect(at(peer, S1)).toEqual({ x: 50, y: 1050 });
    }
    expect(projectDocToJSON(dropper.doc)).toEqual(projectDocToJSON(mover.doc));
  });
});

describe("groups", () => {
  it("group and ungroup keep every absolute position", () => {
    const project = projectWith([sticky(S1, 10, 20), sticky(S2, 300, 400, { rotation: 30 })]);
    const before = [at(project, S1), at(project, S2)];
    const group = groupNodes(project, BOARD, [S1, S2]);
    expect(group).not.toBeNull();
    expect([at(project, S1), at(project, S2)]).toEqual(before);
    moveNodes(project, BOARD, [group as NodeId], 5, 5);
    const moved = [at(project, S1), at(project, S2)];
    expect(ungroupNodes(project, BOARD, [group as NodeId]).sort()).toEqual([S1, S2]);
    expect([at(project, S1), at(project, S2)]).toEqual(moved);
    expect(fields(project, S1)?.rotation).toBe(0);
    expect(fields(project, S2)?.rotation).toBe(30);
    expect(parentOf(project, S1)).toBeUndefined();
  });

  it("stacks the members as one block right above the group", () => {
    const project = projectWith([
      frame("frame0000001"),
      frame("frame0000002"),
      frame("frame0000003"),
    ]);
    const group = groupNodes(project, BOARD, [id("frame0000001"), id("frame0000003")]);
    expect(readZOrder(project, BOARD)).toEqual([
      group,
      "frame0000001",
      "frame0000003",
      "frame0000002",
    ]);
  });

  it("spans its members as they are now, and disappears without any", () => {
    const project = projectWith([sticky(S1, 0, 0), sticky(S2, 200, 100)]);
    const group = groupNodes(project, BOARD, [S1, S2]) as NodeId;
    expect(boxOf(project, group)).toMatchObject({ x: 0, y: 0, w: 300, h: 200 });
    // A member moved alone (selected inside the group) stretches the group.
    moveNodes(project, BOARD, [S2], 100, 0);
    expect(boxOf(project, group)).toMatchObject({ x: 0, y: 0, w: 400, h: 200 });
    expect(deleteNodes(project, BOARD, [S2])).toEqual([S2]);
    expect(boxOf(project, group)).toMatchObject({ x: 0, y: 0, w: 100, h: 100 });
    // Deleting the last member deletes the group too.
    expect(deleteNodes(project, BOARD, [S1]).sort()).toEqual([group, S1].sort());
    expect(fields(project, group)).toBeUndefined();
  });

  it("merges a grouping with a peer deleting a member", () => {
    const seed = projectWith([sticky(S1, 0, 0), sticky(S2, 200, 100), sticky(S3, 500, 500)]);
    const [grouper, deleter] = fork(seed);
    const group = groupNodes(grouper, BOARD, [S1, S2]) as NodeId;
    deleteNodes(deleter, BOARD, [S2]);
    sync(grouper, deleter);
    for (const peer of [grouper, deleter]) {
      expect(parentOf(peer, S1)).toBe(group);
      expect(fields(peer, S2)).toBeUndefined();
      expect(boxOf(peer, group)).toMatchObject({ x: 0, y: 0, w: 100, h: 100 });
    }
    expect(projectDocToJSON(grouper.doc)).toEqual(projectDocToJSON(deleter.doc));
  });

  it("hides a group whose members a peer all deleted meanwhile, without writing", () => {
    const seed = projectWith([sticky(S1, 0, 0), sticky(S2, 200, 100)]);
    const [grouper, deleter] = fork(seed);
    const group = groupNodes(grouper, BOARD, [S1, S2]) as NodeId;
    deleteNodes(deleter, BOARD, [S1, S2]);
    sync(grouper, deleter);
    for (const peer of [grouper, deleter]) {
      expect(fields(peer, group)).toMatchObject({ type: "group" });
      expect(readBoardNodes(peer, BOARD).map((node) => node.id)).toEqual([]);
    }
  });
});
