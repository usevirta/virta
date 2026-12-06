import { NodeId, Vid, type ProjectDocAccessor } from "@virta/schema";
import { createFlow, createStartingPoint, readFlows, readStartingPoints } from "@virta/schema/ops";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createDeleteRequests } from "./node-ops";
import { createBoardUndo, type BoardUndo } from "./undo";

const A = NodeId.parse("frame0000001");
const B = NodeId.parse("frame0000002");
const C = NodeId.parse("frame0000003");
const VID = Vid.parse("a1b2c3d4");

let undo: BoardUndo | null = null;
afterEach(() => {
  undo?.destroy();
  undo = null;
});

function setup(): ProjectDocAccessor {
  const project = projectWith([frame(A), frame(B, { x: 600 }), frame(C, { x: 1200 })]);
  createFlow(project, BOARD, { from: { frameId: A, vid: VID }, to: { frameId: B } });
  createFlow(project, BOARD, { from: { frameId: B, vid: VID }, to: { frameId: A } });
  createStartingPoint(project, BOARD, { frameId: A, name: "Main" });
  undo = createBoardUndo(project);
  return project;
}

describe("delete requests", () => {
  it("deletes at once when nothing of the prototype goes along", () => {
    const project = setup();
    const requests = createDeleteRequests();
    const onDeleted = vi.fn();
    requests.request({ project, boardId: BOARD, ids: [C], onDeleted });
    expect(requests.getSnapshot()).toBeNull();
    expect(onDeleted).toHaveBeenCalledWith([C]);
  });

  it("waits for confirmation and lists what goes along, then deletes in one undo step", () => {
    const project = setup();
    const requests = createDeleteRequests();
    const onDeleted = vi.fn();
    const listener = vi.fn();
    requests.subscribe(listener);
    requests.request({ project, boardId: BOARD, ids: [A], onDeleted });
    const pending = requests.getSnapshot();
    expect(pending?.impact.flows).toHaveLength(2);
    expect(pending?.impact.startingPoints.map((start) => start.name)).toEqual(["Main"]);
    expect(readFlows(project, BOARD)).toHaveLength(2);
    expect(onDeleted).not.toHaveBeenCalled();

    requests.confirm();
    expect(requests.getSnapshot()).toBeNull();
    expect(onDeleted).toHaveBeenCalledWith([A]);
    expect(readFlows(project, BOARD)).toEqual([]);
    expect(readStartingPoints(project, BOARD)).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(2);

    expect(undo?.undo()).toBe(true);
    expect(project.boards.at(BOARD)?.record("nodes")?.has(A)).toBe(true);
    expect(readFlows(project, BOARD)).toHaveLength(2);
    expect(readStartingPoints(project, BOARD).map((start) => start.name)).toEqual(["Main"]);
  });

  it("keeps everything when the warning is cancelled", () => {
    const project = setup();
    const requests = createDeleteRequests();
    requests.request({ project, boardId: BOARD, ids: [B] });
    requests.cancel();
    requests.confirm();
    expect(requests.getSnapshot()).toBeNull();
    expect(project.boards.at(BOARD)?.record("nodes")?.has(B)).toBe(true);
    expect(readFlows(project, BOARD)).toHaveLength(2);
  });
});
