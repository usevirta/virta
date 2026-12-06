import { useMemo } from "react";
import { useCamera } from "../../canvas/camera-hooks";
import { boardToScreen, type Camera, type Rect } from "../../canvas/coords";
import { readBoardNodes, sameBoardNodes } from "../../canvas/selection/board-nodes";
import { useYValue } from "../useYValue";
import { actorColorVars, actorLabel } from "./peer-style";
import type { CameraStore } from "../../canvas/camera";
import type { PeerPresence } from "../presence";
import type { BoardId, NodeId, ProjectDocAccessor, Vid } from "@virta/schema";
import type { CSSProperties } from "react";
import "./presence.css";

/**
 * Where an element is inside a frame, in board units from the frame's top-left corner (the
 * frame's rect map); null when the frame does not show it.
 */
export type ElementRectLookup = (frameId: NodeId, vid: Vid) => Rect | null;

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  peers: readonly PeerPresence[];
  camera: CameraStore;
  /** Rects of elements inside frames; without it element selections show on their frame. */
  elementRect?: ElementRectLookup;
};

type Outline = {
  key: string;
  kind: "node" | "element";
  box: Rect;
  rotation: number;
  peer: PeerPresence;
};

function screenStyle(box: Rect, rotation: number, camera: Camera): CSSProperties {
  const topLeft = boardToScreen({ x: box.x, y: box.y }, camera);
  return {
    left: topLeft.x,
    top: topLeft.y,
    width: box.w * camera.zoom,
    height: box.h * camera.zoom,
    transform: rotation === 0 ? undefined : `rotate(${rotation}deg)`,
  };
}

/**
 * Colored outlines of what the other actors on this board selected (mock board.css
 * `.bd-remote-sel`), each tagged with the actor's name. An element selected inside a frame is
 * outlined on its own rect from the frame's rect map.
 */
export function RemoteSelections({ project, boardId, peers, camera, elementRect }: Props) {
  const cam = useCamera(camera);
  const board = project.boards.at(boardId);
  const nodes = useYValue(board?.y ?? null, () => readBoardNodes(project, boardId), sameBoardNodes);
  const byId = useMemo(() => new Map((nodes ?? []).map((node) => [node.id, node])), [nodes]);

  const outlines: Outline[] = [];
  for (const peer of peers) {
    if (peer.boardId !== boardId) continue;
    const { nodeIds, vid } = peer.selection;
    for (const id of nodeIds) {
      const node = byId.get(id);
      if (!node) continue;
      const element = vid === null ? null : (elementRect?.(id, vid) ?? null);
      if (element) {
        outlines.push({
          key: `${peer.clientId}:${id}:${vid}`,
          kind: "element",
          box: { x: node.box.x + element.x, y: node.box.y + element.y, w: element.w, h: element.h },
          rotation: 0,
          peer,
        });
        continue;
      }
      outlines.push({
        key: `${peer.clientId}:${id}`,
        kind: "node",
        box: node.box,
        rotation: node.box.rotation,
        peer,
      });
    }
  }

  return (
    <div className="pr-layer">
      {outlines.map((outline) => (
        <div
          key={outline.key}
          className="pr-sel"
          style={{
            ...actorColorVars(outline.peer.actor),
            ...screenStyle(outline.box, outline.rotation, cam),
          }}
          data-testid="remote-selection"
          data-kind={outline.kind}
        >
          <span className="pr-sel__tag">{actorLabel(outline.peer.actor)}</span>
        </div>
      ))}
    </div>
  );
}
