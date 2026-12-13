import { useMemo } from "react";
import { useCamera } from "../../canvas/camera-hooks";
import { boardToScreen, type Camera, type Rect } from "../../canvas/coords";
import { readBoardNodes, sameBoardNodes } from "../../canvas/selection/board-nodes";
import { useT } from "../../i18n/hooks";
import { Icon } from "../../ui";
import { groupPeers } from "../presence";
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
  /** `editing`: the actor is editing the node's text (cooperative lock, canvas/text-editing). */
  kind: "node" | "element" | "editing";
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
 * outlined on its own rect from the frame's rect map. A node whose text an actor is editing is
 * tagged "is editing": its text editor does not open here meanwhile.
 */
export function RemoteSelections({ project, boardId, peers, camera, elementRect }: Props) {
  const t = useT("common");
  const cam = useCamera(camera);
  const board = project.boards.at(boardId);
  const nodes = useYValue(board?.y ?? null, () => readBoardNodes(project, boardId), sameBoardNodes);
  const byId = useMemo(() => new Map((nodes ?? []).map((node) => [node.id, node])), [nodes]);

  const outlines: Outline[] = [];
  const onBoard = peers.filter((peer) => peer.boardId === boardId);
  const active = new Set(groupPeers(onBoard).map(({ peer }) => peer.clientId));
  for (const peer of onBoard) {
    const editing = peer.editing?.kind === "node" ? byId.get(peer.editing.id) : undefined;
    if (editing) {
      outlines.push({
        key: `${peer.clientId}:${editing.id}:editing`,
        kind: "editing",
        box: editing.box,
        rotation: editing.box.rotation,
        peer,
      });
    }
    // Keep every text lock visible, even when another tab owns the actor's current selection.
    if (!active.has(peer.clientId)) continue;
    const { nodeIds, vid } = peer.selection;
    for (const id of nodeIds) {
      const node = byId.get(id);
      if (!node || node === editing) continue;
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
          {outline.kind === "editing" ? (
            <span className="pr-sel__tag">
              <Icon name="type" />
              {t("textLock.tag", { name: actorLabel(outline.peer.actor) })}
            </span>
          ) : (
            <span className="pr-sel__tag">{actorLabel(outline.peer.actor)}</span>
          )}
        </div>
      ))}
    </div>
  );
}
