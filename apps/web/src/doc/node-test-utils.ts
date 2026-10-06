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
  type Flow,
  type FrameNode,
  type Node,
  type ProjectDocAccessor,
} from "@virta/schema";

export const BOARD = BoardId.parse("board0000001");

export function emptyProject(): ProjectDocAccessor {
  const project = projectDoc(
    createProjectDoc(
      {
        settings: {
          breakpoints: [{ id: "desktop", name: "Desktop", width: 1440 }],
          defaultBreakpointId: "desktop",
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
export function projectWith(nodes: Node[]): ProjectDocAccessor {
  const project = emptyProject();
  for (const node of nodes) addNode(project, BOARD, node, "system");
  return project;
}
