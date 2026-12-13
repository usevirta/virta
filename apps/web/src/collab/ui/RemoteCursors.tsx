import { useCamera } from "../../canvas/camera-hooks";
import { boardToScreen } from "../../canvas/coords";
import { cx, Icon } from "../../ui";
import { actorKey, groupPeers } from "../presence";
import { actorColorVars, actorLabel } from "./peer-style";
import type { CameraStore } from "../../canvas/camera";
import type { PeerPresence } from "../presence";
import type { BoardId } from "@virta/schema";
import "./presence.css";

type Props = {
  peers: readonly PeerPresence[];
  /** The board on screen: only the actors on it show a cursor. */
  boardId: BoardId;
  camera: CameraStore;
};

/**
 * Named cursors of the other actors on this board (mock board.css `.bd-cursor`). The name is
 * always shown, so color is never the only cue; agents carry a hexagon mark before their label.
 */
export function RemoteCursors({ peers, boardId, camera }: Props) {
  const cam = useCamera(camera);
  return (
    <div className="pr-layer">
      {groupPeers(peers.filter((peer) => peer.boardId === boardId)).map(({ peer }) => {
        if (peer.cursor === null) return null;
        const point = boardToScreen(peer.cursor, cam);
        const agent = peer.actor.kind === "agent";
        return (
          <div
            key={actorKey(peer.actor)}
            className={cx("pr-cursor", agent && "pr-cursor--agent")}
            style={{
              ...actorColorVars(peer.actor),
              transform: `translate(${point.x.toFixed(1)}px, ${point.y.toFixed(1)}px)`,
            }}
            data-testid="remote-cursor"
          >
            <svg viewBox="0 0 16 18" aria-hidden="true">
              <path d="M1.5 1.5l12 6.5-5.2 1.6-2.4 5.4z" />
            </svg>
            <span className="pr-cursor__name">
              {agent ? (
                <span className="pr-cursor__hex" aria-hidden="true">
                  <Icon name="spark" />
                </span>
              ) : null}
              {actorLabel(peer.actor)}
            </span>
          </div>
        );
      })}
    </div>
  );
}
