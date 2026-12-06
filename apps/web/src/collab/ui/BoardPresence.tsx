import { useEffect, useRef } from "react";
import { clientToScreen, screenToBoard, visibleBoardRect } from "../../canvas/coords";
import { RemoteCursors } from "./RemoteCursors";
import { RemoteSelections, type ElementRectLookup } from "./RemoteSelections";
import type { CameraStore } from "../../canvas/camera";
import type { PeerPresence, PresencePublisher, PresenceSelectionSource } from "../presence";
import type { BoardId, ProjectDocAccessor } from "@virta/schema";
import "./presence.css";

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  camera: CameraStore;
  peers: readonly PeerPresence[];
  /** This client's presence; null while signed out or offline. */
  publisher: PresencePublisher | null;
  /** The local selection: board nodes, plus the selected element in frame edit mode. */
  selection: PresenceSelectionSource;
  elementRect?: ElementRectLookup;
};

/**
 * Multiplayer on the board, as a canvas overlay: shares this client's board, cursor, selection and
 * viewport, and draws the other actors' selections and cursors. It never takes the pointer.
 */
export function BoardPresence({
  project,
  boardId,
  camera,
  peers,
  publisher,
  selection,
  elementRect,
}: Props) {
  const rootRef = useRef<HTMLDivElement>(null);

  // Board, selection and viewport follow their stores; leaving the board clears them.
  useEffect(() => {
    if (!publisher) return;
    const shareSelection = () => {
      publisher.update({ selection: selection.getSnapshot() });
    };
    const shareViewport = () => {
      publisher.update({ viewport: visibleBoardRect(camera.getSnapshot(), camera.getViewport()) });
    };
    publisher.update({ boardId });
    shareSelection();
    shareViewport();
    const offSelection = selection.subscribe(shareSelection);
    const offCamera = camera.subscribe(shareViewport);
    return () => {
      offSelection();
      offCamera();
      publisher.update({
        boardId: null,
        cursor: null,
        selection: { nodeIds: [], vid: null },
        viewport: null,
      });
    };
  }, [publisher, boardId, selection, camera]);

  // The pointer anywhere on the canvas, in board coordinates; off the canvas there is no cursor.
  useEffect(() => {
    const canvas = rootRef.current?.parentElement;
    if (!publisher || !canvas) return;
    const onMove = (event: PointerEvent) => {
      const screen = clientToScreen(
        { x: event.clientX, y: event.clientY },
        canvas.getBoundingClientRect(),
      );
      const point = screenToBoard(screen, camera.getSnapshot());
      publisher.update({ cursor: { x: Math.round(point.x), y: Math.round(point.y) } });
    };
    const onLeave = () => {
      publisher.update({ cursor: null });
    };
    canvas.addEventListener("pointermove", onMove);
    canvas.addEventListener("pointerleave", onLeave);
    return () => {
      canvas.removeEventListener("pointermove", onMove);
      canvas.removeEventListener("pointerleave", onLeave);
    };
  }, [publisher, camera]);

  return (
    <div ref={rootRef} className="pr">
      <RemoteSelections
        project={project}
        boardId={boardId}
        peers={peers}
        camera={camera}
        elementRect={elementRect}
      />
      <RemoteCursors peers={peers} boardId={boardId} camera={camera} />
    </div>
  );
}
