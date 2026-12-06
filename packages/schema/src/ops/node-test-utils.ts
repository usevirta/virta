import * as Y from "yjs";
import {
  addBoard,
  addNode,
  BoardId,
  createProjectDoc,
  FlowId,
  NodeId,
  PageId,
  projectDoc,
  Vid,
  type Breakpoint,
  type Flow,
  type FrameNode,
  type Node,
  type ProjectDocAccessor,
} from "../index";

export const BOARD = BoardId.parse("board0000001");

export const DESKTOP: Breakpoint = { id: "desktop", name: "Desktop", width: 1440 };
export const TABLET: Breakpoint = { id: "tablet", name: "Tablet", width: 768 };
export const MOBILE: Breakpoint = { id: "mobile", name: "Mobile", width: 390 };

export function emptyProject(breakpoints: Breakpoint[] = [DESKTOP]): ProjectDocAccessor {
  const project = projectDoc(
    createProjectDoc(
      {
        settings: {
          breakpoints,
          defaultBreakpointId: breakpoints[0]?.id ?? "desktop",
          visualEditor: { writeTailwind: false },
        },
        libraryPrefix: "app",
      },
      "system",
    ),
  );
  addBoard(
    project,
    { id: BOARD, name: "Board 1", order: 0, nodes: {}, zOrder: [], flows: {}, startingPoints: {} },
    "system",
  );
  return project;
}

export function frame(id: string, patch: Partial<FrameNode> = {}): FrameNode {
  return {
    id: NodeId.parse(id),
    type: "frame",
    x: 0,
    y: 0,
    w: 400,
    h: 300,
    rotation: 0,
    locked: false,
    pageId: PageId.parse("page00000001"),
    snapshotId: null,
    viewport: { width: 400, height: 300 },
    clip: true,
    ...patch,
  };
}

export function group(id: string, parentId?: string): Node {
  return {
    id: NodeId.parse(id),
    type: "group",
    x: 0,
    y: 0,
    w: 100,
    h: 100,
    rotation: 0,
    locked: false,
    ...(parentId === undefined ? {} : { parentId: NodeId.parse(parentId) }),
  };
}

export function flow(id: string, from: string, to: string): Flow {
  return {
    id: FlowId.parse(id),
    from: { frameId: NodeId.parse(from), vid: Vid.parse("a1b2c3d4") },
    trigger: "click",
    to: { frameId: NodeId.parse(to) },
    presentation: "navigate",
    animation: "instant",
    durationMs: 0,
    easing: "ease-out",
  };
}

/** A project with the given nodes added in order (origin `system`, so undo never records them). */
export function projectWith(nodes: Node[], breakpoints?: Breakpoint[]): ProjectDocAccessor {
  const project = emptyProject(breakpoints);
  for (const node of nodes) addNode(project, BOARD, node, "system");
  return project;
}

export type TestUndo = {
  undo: () => boolean;
  redo: () => boolean;
  canUndo: () => boolean;
  stopCapturing: () => void;
  destroy: () => void;
};

/** Minimal undo of the "user" origin over the project, to assert an operation is one undo step. */
export function testUndo(project: ProjectDocAccessor): TestUndo {
  const manager = new Y.UndoManager(
    [project.boards.y, project.pages.y, project.snapshots.y, project.meta.y],
    { trackedOrigins: new Set(["user"]), captureTimeout: 500 },
  );
  return {
    undo: () => manager.undo() !== null,
    redo: () => manager.redo() !== null,
    canUndo: () => manager.canUndo(),
    stopCapturing: () => {
      manager.stopCapturing();
    },
    destroy: () => {
      manager.destroy();
    },
  };
}
