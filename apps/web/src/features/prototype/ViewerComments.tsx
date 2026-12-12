import { PinLayer } from "../comments/CommentPins";
import { ThreadPopover } from "../comments/ThreadPopover";
import type { Device } from "./Screen";
import type { ProjectEventSource } from "../../canvas/frame/asset-alias-events";
import type { FrameHostState } from "../../canvas/frame/FrameHost";
import type { useCommentMode } from "../comments/CommentMode";
import type { BoardId, ProjectRole } from "@virta/schema";

export type ViewerSession = {
  role: ProjectRole;
  self: string;
  events: ProjectEventSource | null;
};

export type ViewerDiscussion = {
  mode: ReturnType<typeof useCommentMode>;
  boardId: BoardId;
  scale: number;
  session: ViewerSession;
  writable: boolean;
};

export function ViewerComments({
  discussion: { mode, boardId, scale, session, writable },
  device: { id, width, height },
  state,
}: {
  discussion: ViewerDiscussion;
  device: Device;
  state: FrameHostState | undefined;
}) {
  if (scale <= 0) return null;
  // Cancel the device and overlay transforms so pins keep their screen size.
  return (
    <div
      className="pv-comments"
      style={{ width: width * scale, height: height * scale, transform: `scale(${1 / scale})` }}
    >
      <PinLayer
        boardId={boardId}
        nodes={[
          {
            id,
            box: { type: "frame", x: 0, y: 0, w: width, h: height, rotation: 0 },
            locked: false,
            parentId: undefined,
          },
        ]}
        camera={{ x: 0, y: 0, zoom: scale }}
        viewport={{ width, height, scroll: { x: state?.scrollX ?? 0, y: state?.scrollY ?? 0 } }}
        rectsOf={() => state?.rects ?? undefined}
        mode={mode}
        writable={writable}
        renderThread={(detail) => (
          <ThreadPopover
            {...detail}
            self={session.self}
            writable={writable}
            path={mode.path}
            events={session.events}
            refresh={mode.reload}
          />
        )}
      />
    </div>
  );
}
