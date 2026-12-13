import {
  useEffect,
  useImperativeHandle,
  type Ref,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent,
  type ReactNode,
} from "react";
import { useErrorMessage } from "../../app/use-error-message";
import { useCamera, useCameraStore } from "../../canvas/camera-hooks";
import {
  boardToScreen,
  clientToScreen,
  screenToBoard,
  type Camera,
  type Size,
  type Point,
} from "../../canvas/coords";
import { readBoardNodes, sameBoardNodes } from "../../canvas/selection/board-nodes";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { openPanel } from "../../shell/panels/registry";
import { Avatar, Button, Checkbox, Icon, Popover } from "../../ui";
import { anchorPosition, makeAnchor, rectangle, pinCamera } from "./anchor-position";
import type { ThreadSummary, useCommentMode } from "./CommentMode";
import type { CameraStore } from "../../canvas/camera";
import type { VidRectMap } from "../../canvas/frame/FrameHost";
import type { PrototypeStore } from "../../canvas/prototype/prototype-store";
import type { Anchor, BoardId, ProjectDocAccessor } from "@virta/schema";
import "./pins.css";

export type PinDetail = {
  anchor: Anchor;
  thread: ThreadSummary | null;
  missing: boolean;
  close: () => void;
  created: (id: string) => void;
};
export type CommentPinActions = {
  showResolved: boolean;
  toggleResolved: () => void;
  createAt: (point: Point) => void;
};
type Props = {
  actions?: Ref<CommentPinActions>;
  project: ProjectDocAccessor;
  boardId: BoardId;
  store: PrototypeStore;
  mode: ReturnType<typeof useCommentMode>;
  writable: boolean;
  jump?: ThreadSummary | null;
  onJump?: (value: null) => void;
  renderThread?: (detail: PinDetail) => ReactNode;
};

function isFrameAnchor(anchor: Anchor) {
  return anchor.kind !== "board" && (anchor.kind !== "area" || !!anchor.frameId);
}

const openComments = () => openPanel("comments.panel");
const EMPTY: ReturnType<typeof readBoardNodes> = [];
type Drag = { id: number; start: Point; end: Point };
export function CommentPins({
  project,
  boardId,
  store,
  mode,
  writable,
  renderThread,
  jump,
  onJump,
  actions,
}: Props) {
  const cameraStore = useCameraStore();
  const camera = useCamera(cameraStore);
  const nodes =
    useYValue(
      project.boards.at(boardId)?.y ?? null,
      () => readBoardNodes(project, boardId),
      sameBoardNodes,
    ) ?? EMPTY;
  const rectsVersion = useSyncExternalStore(store.subscribeRects, store.rectsVersion);
  return (
    <PinLayer
      {...{
        boardId,
        mode,
        writable,
        renderThread,
        jump,
        onJump,
        actions,
        cameraStore,
        camera,
        nodes,
        rectsVersion,
      }}
      rectsOf={store.rectsOf}
    />
  );
}

type LayerProps = Omit<Props, "project" | "store"> & {
  camera: Camera;
  nodes: ReturnType<typeof readBoardNodes>;
  rectsOf: (id: string) => VidRectMap | undefined;
  cameraStore?: CameraStore;
  rectsVersion?: number;
  viewport?: Size & { scroll: Point };
};

export function PinLayer({
  boardId,
  mode,
  writable,
  renderThread,
  jump,
  onJump,
  actions,
  cameraStore,
  camera,
  nodes,
  rectsVersion,
  rectsOf,
  viewport,
}: LayerProps) {
  const t = useT();
  const errorMessage = useErrorMessage();
  const active = mode.context.active;
  const { showResolved: show, setShowResolved: setShow } = mode;
  const [open, setOpen] = useState<string | Anchor | null>(null);
  useImperativeHandle(
    actions,
    () => ({
      showResolved: show,
      toggleResolved: () => setShow((value) => !value),
      createAt: (point: Point) => {
        if (writable) setOpen({ kind: "board", boardId, ...point });
      },
    }),
    [show, setShow, boardId, writable],
  );
  const [drag, setDrag] = useState<Drag | null>(null);
  const request = useRef(0);
  useEffect(
    () => () => {
      request.current++;
    },
    [active, writable],
  );
  const [creating, setCreating] = useState(active && writable);
  if (creating !== (active && writable)) {
    setCreating(active && writable);
    setDrag(null);
    setOpen(null);
  }
  const boxes = useMemo(() => new Map(nodes.map((n) => [n.id, n.box])), [nodes]);
  useEffect(() => {
    if (!cameraStore || !jump || jump.anchor.boardId !== boardId) return;
    const timeout = setTimeout(() => onJump?.(null), 2000);
    return () => clearTimeout(timeout);
  }, [cameraStore, jump, boardId, onJump]);
  useEffect(() => {
    if (!cameraStore || !jump || jump.anchor.boardId !== boardId) return;
    const frame = requestAnimationFrame(() => {
      const { anchor } = jump;
      // An element's fallback is only final once its frame has reported a layout.
      if (anchor.kind === "element" && !rectsOf(anchor.frameId)) return;
      const pos = anchorPosition(anchor, boxes, rectsOf);
      if (!pos) return;
      request.current++;
      cameraStore.setCamera(pinCamera(pos.point, cameraStore.getViewport()));
      setOpen(jump.id);
      onJump?.(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [jump, onJump, boardId, boxes, cameraStore, rectsOf, rectsVersion]);
  const toBoard = (e: PointerEvent<HTMLDivElement>) =>
    screenToBoard(
      clientToScreen({ x: e.clientX, y: e.clientY }, e.currentTarget.getBoundingClientRect()),
      camera,
    );
  function place(start: Point, end: Point) {
    const seq = ++request.current;
    void makeAnchor(
      boardId,
      nodes,
      start,
      end,
      camera.zoom,
      mode.context.pickers,
      viewport?.scroll,
    ).then((anchor) => {
      if (seq !== request.current) return;
      if (viewport && !isFrameAnchor(anchor)) return;
      setOpen(anchor);
    });
  }
  function pin(anchor: Anchor, thread: ThreadSummary | null) {
    if (viewport && !isFrameAnchor(anchor)) return null;
    const pos = anchorPosition(anchor, boxes, rectsOf, viewport?.scroll);
    if (!pos) return null;
    if (
      viewport &&
      (pos.point.x < 0 ||
        pos.point.y < 0 ||
        pos.point.x > viewport.width ||
        pos.point.y > viewport.height)
    )
      return null;
    const point = boardToScreen(pos.point, camera);
    const area = pos.area;
    const key = thread?.id ?? "draft";
    const selected = thread ? open === thread.id : true;
    const name = thread?.creatorName ?? t("pins.new");
    const label = [
      t("pins.open", { name }),
      thread?.number ? `#${thread.number}` : "",
      thread?.unread ? t("pins.unread") : "",
      pos.missing ? t("pins.missing") : "",
    ]
      .filter(Boolean)
      .join(" · ");
    const close = () => setOpen(null);
    const created = (id: string) => {
      mode.reload();
      setOpen(id);
    };
    return (
      <div key={key} className="cm-marker">
        {area && (
          <div
            className="cm-area"
            style={{
              left: area.x * camera.zoom + camera.x,
              top: area.y * camera.zoom + camera.y,
              width: area.w * camera.zoom,
              height: area.h * camera.zoom,
              transform: `rotate(${area.rotation}deg)`,
            }}
          />
        )}
        <Popover
          open={selected}
          onOpenChange={(next) => {
            request.current++;
            setOpen(next && thread ? thread.id : null);
          }}
          // Narrow viewers have no room beside the pin: below it the popover can shift sideways.
          placement={viewport ? "bottom-start" : "right-start"}
          follow
          className="cm-pop"
          aria-label={label}
          trigger={
            <Button
              className="cm-pin"
              data-unread={thread?.unread}
              data-resolved={thread?.status === "resolved"}
              aria-label={label}
              title={label}
              style={
                viewport
                  ? {
                      left: `min(${point.x}px, 100% - var(--pin-size))`,
                      top: `max(${point.y}px, var(--pin-size))`,
                    }
                  : { left: point.x, top: point.y }
              }
            >
              {thread ? (
                <Avatar
                  name={name}
                  agent={thread.authorKind === "agent"}
                  initials={name.slice(0, 2).toUpperCase()}
                />
              ) : (
                <Icon name="comment" />
              )}
              {thread && thread.count > 1 ? <span className="cm-count">{thread.count}</span> : null}
              {pos.missing && <span className="cm-missing">{t("pins.missing")}</span>}
            </Button>
          }
        >
          {selected && renderThread?.({ anchor, thread, missing: pos.missing, close, created })}
        </Popover>
      </div>
    );
  }
  const preview = drag
    ? rectangle(boardToScreen(drag.start, camera), boardToScreen(drag.end, camera))
    : null;
  return (
    <div className="cm-pins">
      {active && !writable && <div className="cm-surface cm-view" aria-hidden="true" />}
      {creating && (
        <div
          className="cm-surface"
          role="button"
          tabIndex={0}
          aria-label={t("pins.new")}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              const p = screenToBoard(
                { x: e.currentTarget.clientWidth / 2, y: e.currentTarget.clientHeight / 2 },
                camera,
              );
              place(p, p);
            }
          }}
          onPointerDown={(e) => {
            if (e.button !== 0 || drag || e.defaultPrevented) return;
            const start = toBoard(e);
            e.currentTarget.setPointerCapture(e.pointerId);
            setDrag({ id: e.pointerId, start, end: start });
          }}
          onPointerMove={(e) => {
            if (drag?.id === e.pointerId) setDrag({ ...drag, end: toBoard(e) });
          }}
          onPointerCancel={() => setDrag(null)}
          onPointerUp={(e) => {
            if (drag?.id === e.pointerId) {
              setDrag(null);
              place(drag.start, toBoard(e));
            }
          }}
        >
          {preview && (
            <div
              className="cm-area"
              style={{ left: preview.x, top: preview.y, width: preview.w, height: preview.h }}
            />
          )}
        </div>
      )}
      {mode.threads.map((thread) =>
        thread.anchor.boardId === boardId &&
        (show || open === thread.id || thread.status === "open")
          ? pin(thread.anchor, thread)
          : null,
      )}
      {writable && open && typeof open !== "string" ? pin(open, null) : null}
      {cameraStore && active && (
        <div className="cm-filter">
          <Button size="sm" variant="ghost" onClick={openComments}>
            {t("thread.title")}
          </Button>
          <Checkbox checked={show} onChange={(e) => setShow(e.currentTarget.checked)}>
            {t("pins.show")}
          </Checkbox>
          {mode.error && (
            <Button size="sm" onClick={mode.reload}>
              {errorMessage(mode.error)}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
