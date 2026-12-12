import { readFlows, readStartingPoints } from "@virta/schema/ops";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { openPanel } from "../../shell/panels/registry";
import { useShellState } from "../../shell/shell-context";
import { activeTab } from "../../shell/shell-store";
import { cx, Icon } from "../../ui";
import { useCamera, useCameraStore } from "../camera-hooks";
import { boardToScreen } from "../coords";
import { readBoardNodes } from "../selection/board-nodes";
import { layoutArrows, type FrameBox } from "./arrow-geometry";
import { ConnectHandle } from "./ConnectHandle";
import { usePrototypeState, type PrototypeStore } from "./prototype-store";
import type { SelectionStore } from "../selection/selection-store";
import type { BoardId, Flow, ProjectDocAccessor } from "@virta/schema";
import "./prototype.css";

/** The inspector tab that shows the arrows (16 · Prototype tab). */
export const PROTOTYPE_TAB = "inspector.prototype";

/** Below this zoom only the selected arrow keeps its label (mock: 0.32). */
const LABEL_MIN_ZOOM = 0.32;

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  readOnly?: boolean;
  selection: SelectionStore;
  store: PrototypeStore;
};

const sameJson = <T,>(a: T, b: T) => JSON.stringify(a) === JSON.stringify(b);

function readFrames(project: ProjectDocAccessor, boardId: BoardId): [string, FrameBox][] {
  return readBoardNodes(project, boardId)
    .filter((node) => node.box.type === "frame")
    .map((node) => {
      const { x, y, w, h, rotation } = node.box;
      return [node.id, { x, y, w, h, rotation }];
    });
}

/**
 * Prototype arrows of the open board (06 · Flows), drawn above the board while the Prototype tab is
 * open: blue curves from the source element to the nearest edge of the destination frame, their
 * labels, and the starting point flags on frames. Clicking an arrow or its label selects the flow;
 * a flag selects its frame. Arrows of an element the frame no longer has are dashed red.
 */
export function FlowArrows({ project, boardId, selection, store, readOnly = true }: Props) {
  const t = useT("common");
  const panels = useShellState((state) => state.panels);
  const active = activeTab(panels, "inspector-tab")?.id === PROTOTYPE_TAB;
  const state = usePrototypeState(store);

  useEffect(() => {
    store.setActive(active);
  }, [store, active]);
  useEffect(() => () => store.setActive(false), [store]);
  // A press on the board surface (a node or the empty board) ends the flow selection.
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest(".sel")) store.selectFlow(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [store]);
  // Selecting nodes ends the flow selection.
  useEffect(
    () =>
      selection.subscribe(() => {
        if (selection.getSnapshot().length > 0) store.selectFlow(null);
      }),
    [selection, store],
  );

  const board = project.boards.at(boardId);
  const flowsMap = board?.record("flows")?.y ?? null;
  const startsMap = board?.record("startingPoints")?.y ?? null;
  const flows = useYValue(flowsMap, () => readFlows(project, boardId), sameJson) ?? [];
  const starts = useYValue(startsMap, () => readStartingPoints(project, boardId), sameJson) ?? [];
  const frameList = useYValue(board?.y ?? null, () => readFrames(project, boardId), sameJson);
  const frames = useMemo(() => new Map(frameList ?? []), [frameList]);
  const camera = useCamera(useCameraStore());
  // Re-renders when a frame reports element rects.
  useSyncExternalStore(store.subscribeRects, store.rectsVersion);

  if (!active) return null;

  const arrows = layoutArrows(flows, frames, (id) => store.rectsOf(id), camera);

  const select = (flowId: string) => {
    selection.clear();
    store.selectFlow(flowId);
    openPanel(PROTOTYPE_TAB);
  };
  const byId = new Map<string, Flow>(flows.map((flow) => [flow.id, flow]));

  return (
    <div className="pf-layer" data-testid="flow-arrows">
      <svg className="pf-svg" aria-hidden="true">
        {arrows.map(({ flowId, arrow, hot, broken }) => (
          <g
            key={flowId}
            className={cx(
              "pf-flow",
              state.flowId === flowId && "is-selected",
              broken && "is-broken",
            )}
            data-flow-id={flowId}
          >
            {hot ? (
              <rect className="pf-hot" x={hot.x} y={hot.y} width={hot.w} height={hot.h} rx={4} />
            ) : null}
            <path
              className="pf-hit"
              d={arrow.path}
              onPointerDown={(event) => {
                event.stopPropagation();
                select(flowId);
              }}
            />
            <path className="pf-line" d={arrow.path} />
            <path className="pf-head" d={arrow.head} />
            <circle className="pf-dot" cx={arrow.start.x} cy={arrow.start.y} r={4.5} />
          </g>
        ))}
      </svg>
      {arrows.map(({ flowId, arrow }) => {
        const flow = byId.get(flowId);
        const selected = state.flowId === flowId;
        if (!flow || (!selected && camera.zoom <= LABEL_MIN_ZOOM)) return null;
        const trigger = t(`prototype.triggerShort.${flow.trigger}`);
        const animation = t(`prototype.animation.${flow.animation}`);
        return (
          <button
            key={flowId}
            type="button"
            className={cx("pf-tag", selected && "is-selected")}
            style={{ left: arrow.mid.x, top: arrow.mid.y }}
            aria-pressed={selected}
            onPointerDown={(event) => {
              event.stopPropagation();
            }}
            onClick={() => {
              select(flowId);
            }}
          >
            {t("prototype.arrowLabel", { trigger, animation })}
          </button>
        );
      })}
      {!readOnly && (
        <ConnectHandle
          project={project}
          boardId={boardId}
          frames={frames}
          camera={camera}
          store={store}
          select={select}
        />
      )}
      {starts.map((start) => {
        const frame = frames.get(start.frameId);
        if (!frame) return null;
        const at = boardToScreen(frame, camera);
        return (
          <button
            key={start.id}
            type="button"
            className="pf-start"
            style={{ left: at.x + 8, top: at.y + 8 }}
            title={start.description}
            aria-label={t("prototype.startFlag", { name: start.name })}
            onPointerDown={(event) => {
              event.stopPropagation();
            }}
            onClick={() => {
              store.selectFlow(null);
              selection.set([start.frameId]);
              openPanel(PROTOTYPE_TAB);
            }}
          >
            <Icon name="play" size="sm" />
            <span className="v-ellipsis">{start.name}</span>
          </button>
        );
      })}
    </div>
  );
}
