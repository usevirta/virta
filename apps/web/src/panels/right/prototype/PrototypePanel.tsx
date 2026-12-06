// The core tabs are defined first: the prototype tab below replaces the shell's placeholder.
import "../../../shell/panels/core-panels";
import { BoardId, FrameNode, type Flow, type NodeId, type ProjectDocAccessor } from "@virta/schema";
import { deleteFlow, readFlows } from "@virta/schema/ops";
import { useSyncExternalStore } from "react";
import { readBreakpointName } from "../../../canvas/frame/frame-props";
import { flowTargetFrame, frameTitle } from "../../../canvas/prototype/flow-labels";
import { PROTOTYPE_TAB } from "../../../canvas/prototype/FlowArrows";
import { usePrototypeState, type PrototypeStore } from "../../../canvas/prototype/prototype-store";
import { useYValue } from "../../../collab/useYValue";
import { useT } from "../../../i18n/hooks";
import { definePanel } from "../../../shell/panels/registry";
import { Button, EmptyState, Icon, Prop, Section } from "../../../ui";
import { useLeftPanel, type LeftPanelValue } from "../../left/left-context";
import { FrameStartingPoint, StartingPointsList } from "./StartingPoints";
import "./prototype-panel.css";

const sameJson = <T,>(a: T, b: T) => JSON.stringify(a) === JSON.stringify(b);

type Context = {
  panel: LeftPanelValue;
  boardId: BoardId;
  store: PrototypeStore | null;
};

/**
 * The Prototype tab (06 · Flows, mock `inspector.prototype`): the selected flow, the prototype
 * sections of a selected frame (starting point, links, present), or the board's starting points
 * and link count. While it is open the board shows the flow arrows (FlowArrows).
 */
function PrototypePanel() {
  const t = useT("common");
  const panel = useLeftPanel();
  const boardId = BoardId.safeParse(panel?.boardId);
  if (!panel || !boardId.success) {
    return (
      <EmptyState icon="flow" title={t("shell.tabs.nothingSelected")} className="shell-tab-empty">
        {t("shell.tabs.prototypeEmpty")}
      </EmptyState>
    );
  }
  return <Prototype panel={panel} boardId={boardId.data} store={panel.prototype ?? null} />;
}

function Prototype({ panel, boardId, store }: Context) {
  const { project, selection } = panel;
  const state = usePrototypeState(store);
  const ids = useSyncExternalStore(selection.subscribe, selection.getSnapshot);
  const board = project.boards.at(boardId);
  const flows =
    useYValue(board?.record("flows")?.y ?? null, () => readFlows(project, boardId), sameJson) ?? [];
  const only = ids.length === 1 ? ids[0] : undefined;
  const isFrame =
    useYValue(
      board?.record("nodes")?.y ?? null,
      () => only !== undefined && board?.record("nodes")?.at(only)?.get("type") === "frame",
    ) ?? false;
  const flow = flows.find((entry) => entry.id === state.flowId);
  const onPresent = store?.present ?? null;

  if (flow) {
    return <FlowSummary context={{ panel, boardId, store }} flow={flow} />;
  }
  if (only !== undefined && isFrame) {
    const outgoing = flows.filter((entry) => entry.from.frameId === only);
    const incoming = flows.filter((entry) => flowTargetFrame(entry) === only).length;
    return (
      <>
        <FrameStartingPoint
          project={project}
          boardId={boardId}
          frameId={only}
          readOnly={panel.readOnly}
        />
        <FrameLinks context={{ panel, boardId, store }} outgoing={outgoing} incoming={incoming} />
        <FramePresent project={project} boardId={boardId} frameId={only} onPresent={onPresent} />
      </>
    );
  }
  return (
    <>
      <StartingPointsList
        project={project}
        boardId={boardId}
        readOnly={panel.readOnly}
        onPresent={onPresent}
      />
      <BoardLinks count={flows.length} />
    </>
  );
}

function useFlowNames(project: ProjectDocAccessor, boardId: BoardId) {
  const t = useT("common");
  const frame = (frameId: string) => {
    const title = frameTitle(project, boardId, frameId);
    if (title === null) return t("prototype.missingFrame");
    return title || t("prototype.untitledFrame");
  };
  return {
    source: (flow: Flow) => t("prototype.element", { vid: flow.from.vid }),
    target: (flow: Flow) =>
      "frameId" in flow.to ? frame(flow.to.frameId) : t(`prototype.action.${flow.to.action}`),
    frame,
  };
}

/**
 * A selected flow (mock flow editor): where it goes, how it is triggered and animated, and removing
 * it. The fields become editable with the flow panel (M7-03).
 */
function FlowSummary({ context, flow }: { context: Context; flow: Flow }) {
  const t = useT("common");
  const { panel, boardId, store } = context;
  const names = useFlowNames(panel.project, boardId);
  return (
    <div className="pp-flow" data-testid="flow-summary">
      <div className="pp-route">
        <div className="pp-route__node">
          <Icon name="target" size="sm" />
          <span className="v-ellipsis">
            {names.frame(flow.from.frameId)} · {names.source(flow)}
          </span>
        </div>
        <div className="pp-route__arrow">
          <Icon name="arrowDown" size="sm" />
        </div>
        <div className="pp-route__node is-to">
          <Icon name="frame" size="sm" />
          <span className="v-ellipsis">{names.target(flow)}</span>
        </div>
      </div>
      <Section
        title={
          <span className="pp-title">
            <Icon name="flow" size="sm" />
            {t("prototype.flow.interaction")}
          </span>
        }
        aria-label={t("prototype.flow.interaction")}
      >
        <Prop label={t("prototype.flow.trigger")}>
          <span>{t(`prototype.trigger.${flow.trigger}`)}</span>
        </Prop>
        <Prop label={t("prototype.flow.action")}>
          <span>
            {"frameId" in flow.to
              ? t(`prototype.presentation.${flow.presentation}`)
              : t(`prototype.action.${flow.to.action}`)}
          </span>
        </Prop>
        {"frameId" in flow.to ? (
          <Prop label={t("prototype.flow.destination")}>
            <span className="v-ellipsis">{names.target(flow)}</span>
          </Prop>
        ) : null}
      </Section>
      <Section
        title={
          <span className="pp-title">
            <Icon name="spark" size="sm" />
            {t("prototype.flow.animation")}
          </span>
        }
        aria-label={t("prototype.flow.animation")}
      >
        <Prop label={t("prototype.flow.type")}>
          <span>{t(`prototype.animation.${flow.animation}`)}</span>
        </Prop>
        <Prop label={t("prototype.flow.duration")}>
          <span>
            {t("prototype.flow.durationValue", { ms: flow.durationMs, easing: flow.easing })}
          </span>
        </Prop>
      </Section>
      <div className="pp-foot">
        <Button
          variant="ghost"
          size="sm"
          disabled={panel.readOnly}
          onClick={() => {
            if (deleteFlow(panel.project, boardId, flow.id)) store?.selectFlow(null);
          }}
        >
          <Icon name="trash" />
          {t("prototype.flow.remove")}
        </Button>
      </div>
    </div>
  );
}

function FrameLinks({
  context,
  outgoing,
  incoming,
}: {
  context: Context;
  outgoing: readonly Flow[];
  incoming: number;
}) {
  const t = useT("common");
  const { panel, boardId, store } = context;
  const names = useFlowNames(panel.project, boardId);
  return (
    <Section
      title={
        <span className="pp-title">
          <Icon name="link" size="sm" />
          {t("prototype.links.frameTitle")}
        </span>
      }
      aria-label={t("prototype.links.frameTitle")}
    >
      {outgoing.length === 0 ? (
        <p className="v-muted pp-text">{t("prototype.links.frameEmpty")}</p>
      ) : (
        outgoing.map((flow) => (
          <button
            key={flow.id}
            type="button"
            className="pp-card"
            data-flow-id={flow.id}
            onClick={() => {
              panel.selection.clear();
              store?.selectFlow(flow.id);
            }}
          >
            <span className="pp-card__trigger">
              <Icon name="cursorClick" size="sm" />
              <span className="v-ellipsis">
                {t("prototype.links.cardSource", {
                  element: names.source(flow),
                  trigger: t(`prototype.trigger.${flow.trigger}`),
                })}
              </span>
            </span>
            <span className="pp-card__to">
              <Icon name="arrowRight" size="sm" />
              <span className="v-ellipsis">{names.target(flow)}</span>
            </span>
          </button>
        ))
      )}
      {incoming > 0 ? (
        <p className="v-micro pp-text">{t("prototype.links.incoming", { count: incoming })}</p>
      ) : null}
    </Section>
  );
}

function FramePresent({
  project,
  boardId,
  frameId,
  onPresent,
}: {
  project: ProjectDocAccessor;
  boardId: BoardId;
  frameId: NodeId;
  onPresent: PrototypeStore["present"];
}) {
  const t = useT("common");
  const node = project.boards.at(boardId)?.record("nodes")?.at(frameId)?.y ?? null;
  const viewport = useYValue(
    node,
    () => {
      const parsed = FrameNode.shape.viewport.safeParse(node?.get("viewport"));
      return parsed.success ? parsed.data : null;
    },
    sameJson,
  );
  const breakpoint =
    useYValue(project.meta.y, () => readBreakpointName(project, viewport?.breakpointId)) ?? null;
  const width = viewport ? Math.round(viewport.width) : null;
  return (
    <Section
      title={
        <span className="pp-title">
          <Icon name="present" size="sm" />
          {t("prototype.device.title")}
        </span>
      }
      aria-label={t("prototype.device.title")}
    >
      {width !== null ? (
        <Prop label={t("prototype.device.viewport")}>
          <span>
            {breakpoint
              ? t("canvas.frame.breakpoint", { name: breakpoint, width })
              : t("canvas.frame.customViewport", { width })}
          </span>
        </Prop>
      ) : null}
      <Button
        variant="primary"
        size="sm"
        block
        disabled={!onPresent}
        onClick={() => {
          onPresent?.({ frameId });
        }}
      >
        <Icon name="play" />
        {t("prototype.device.present")}
      </Button>
    </Section>
  );
}

function BoardLinks({ count }: { count: number }) {
  const t = useT("common");
  return (
    <Section
      title={
        <span className="pp-title">
          <Icon name="link" size="sm" />
          {t("prototype.links.title")}
        </span>
      }
      aria-label={t("prototype.links.title")}
    >
      <p className="v-muted pp-text">{t("prototype.links.count", { count })}</p>
    </Section>
  );
}

definePanel({
  id: PROTOTYPE_TAB,
  titleKey: "shell.tabs.prototype",
  icon: "flow",
  placement: "inspector-tab",
  order: 20,
  component: PrototypePanel,
});
