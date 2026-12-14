import { viewerShortcut } from "@virta/runtime/protocol";
import { can } from "@virta/schema";
import { readBoardNodes, readFlows, readStartingPoints } from "@virta/schema/ops";
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { useFrameEnv } from "../../canvas/frame/frame-env";
import { readBreakpointName, readFrameProps } from "../../canvas/frame/frame-props";
import { frameTitle } from "../../canvas/prototype/flow-labels";
import { useYValue } from "../../collab/useYValue";
import { useT } from "../../i18n/hooks";
import { Button, Icon, Popover, useReducedMotion, useSmallScreen } from "../../ui";
import { CommentFrames, useCommentMode } from "../comments/CommentMode";
import { layerBox, type LayoutMode } from "./layout";
import { begin, externalUrl } from "./navigator";
import { prototypePath } from "./prototype-link";
import { Screen, type Device } from "./Screen";
import { playback, playTransition, type Playback } from "./transitions";
import { ViewerHints, ViewerMenu } from "./ViewerMenu";
import type { Collect } from "./smart-animate";
import type { ViewerSession } from "./ViewerComments";
import type { FrameEnv } from "../../canvas/frame/frame-env";
import type { BoardId, ProjectDocAccessor, StartingPoint, NodeId, Flow } from "@virta/schema";
import "./viewer.css";

function openExternal(url: string) {
  window.open(url, "_blank", "noopener,noreferrer");
}

type Props = {
  session?: ViewerSession;
  projectId: string;
  project: ProjectDocAccessor;
  boardId: BoardId;
  frame?: string | null;
  start?: string | null;
  /** The frame on top when playback ends, including any open overlay. */
  close: (frameId: NodeId) => void;
};
const same = <T,>(a: T, b: T) => JSON.stringify(a) === JSON.stringify(b);

export function PrototypeViewer({
  session,
  projectId,
  project,
  boardId,
  frame,
  start,
  close,
}: Props) {
  const t = useT("common");
  const env = useFrameEnv(true);
  const devices =
    useYValue(
      project.boards.y,
      () => {
        const nodes = project.boards.at(boardId)?.record("nodes");
        const result: Device[] = [];
        for (const { id, box } of readBoardNodes(project, boardId)) {
          if (box.type !== "frame" || !box.pageId) continue;
          const node = nodes?.at(id)?.y;
          const settings = node && readFrameProps(node);
          if (!settings) continue;
          const dataset = node?.get("dataset");
          result.push({
            id,
            pageId: box.pageId,
            settings,
            width: settings.viewport.width,
            height: settings.viewport.height === "auto" ? box.h : settings.viewport.height,
            dataset: typeof dataset === "string" ? dataset : undefined,
            title: frameTitle(project, boardId, id) || t("viewer.title"),
          });
        }
        return result;
      },
      same,
    ) ?? [];
  const flows = useYValue(project.boards.y, () => readFlows(project, boardId), same) ?? [];
  const points =
    useYValue(project.boards.y, () => readStartingPoints(project, boardId), same)?.filter((p) =>
      devices.some((d) => d.id === p.frameId),
    ) ?? [];
  const point = points.find((p) => p.id === start) ?? points.find((p) => p.frameId === frame);
  const initial =
    point?.frameId ??
    devices.find((d) => d.id === frame)?.id ??
    points[0]?.frameId ??
    devices[0]?.id;
  if (!initial || env === "failed") return <p role="alert">{t("viewer.unavailable")}</p>;
  if (!env) return <p role="status">{t("auth.loading")}</p>;
  return (
    <Player
      {...{ session, projectId, boardId, project, env, devices, flows, points, initial, close }}
      startId={point?.id ?? ""}
    />
  );
}

function Player({
  session,
  projectId,
  boardId,
  project,
  env,
  devices,
  flows,
  points,
  initial,
  close: onClose,
  startId,
}: {
  project: ProjectDocAccessor;
  projectId: string;
  boardId: BoardId;
  env: FrameEnv;
  devices: Device[];
  flows: Flow[];
  points: StartingPoint[];
  initial: NodeId;
  close: Props["close"];
  session?: ViewerSession;
  startId: string;
}) {
  const t = useT("common");
  const [{ state, transition }, dispatch] = useReducer(playback, initial, (id): Playback => ({
    state: begin(id),
  }));
  const reduced = useReducedMotion();
  const small = useSmallScreen();
  const [viewer, setViewer] = useState<HTMLElement | null>(null);
  const [layout, setLayout] = useState<LayoutMode>(small ? "fit" : "designed");
  const [selected, select] = useState(startId);
  const [presenting, present] = useState(false);
  const chrome = !small && !presenting;
  const writable = !!session && can(session.role, "comment");
  const [commenting, setCommenting] = useState(false);
  const comments = useCommentMode(
    session ? project : null,
    projectId,
    session?.events ?? null,
    writable && commenting,
  );
  const [pinned, pin] = useState(false);
  const [flash, show] = useState<{ layer: number; sequence: number } | null>(null);
  useEffect(() => {
    if (!flash) return;
    const timeout = window.setTimeout(() => show(null), 900);
    return () => window.clearTimeout(timeout);
  }, [flash]);
  function hint() {
    if (!pinned && top && !transition)
      show((previous) => ({ layer: top.key, sequence: (previous?.sequence ?? 0) + 1 }));
  }
  const collectors = useRef(new Map<number, Collect>());
  const stage = useRef<HTMLDivElement>(null);
  const [size, resize] = useState({ width: 0, height: 0 });
  const top = state.layers.at(-1);
  const close = () => onClose(top?.id ?? state.start);
  const base = devices.find((d) => d.id === state.layers[0]?.id);
  const breakpoint = useYValue(small ? project.meta.y : null, () =>
    readBreakpointName(project, base?.settings.viewport.breakpointId),
  );
  useLayoutEffect(() => {
    if (!transition) return;
    const controller = new AbortController();
    const finish = () => {
      if (!controller.signal.aborted) dispatch({ done: state.serial });
    };
    const incoming = stage.current?.querySelector<HTMLElement>("[data-incoming]");
    const outgoing = stage.current?.querySelector<HTMLElement>("[data-outgoing]") ?? null;
    // Do not strand the controls if a document never finishes loading.
    const timeout = window.setTimeout(finish, transition.ready ? 62000 : 15000);
    if (transition.ready && incoming)
      void playTransition(
        incoming,
        outgoing,
        transition.flow,
        reduced,
        controller.signal,
        collectors.current,
      ).then(finish);
    return () => {
      controller.abort();
      window.clearTimeout(timeout);
    };
  }, [transition, state.serial, reduced]);
  const point =
    points.find((p) => p.id === selected && p.frameId === state.start) ??
    points.find((p) => p.frameId === state.start);
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) resize(entry.contentRect);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const changed = () => present(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", changed);
    return () => document.removeEventListener("fullscreenchange", changed);
  }, []);
  function exitPresentation() {
    key("Escape");
  }
  function key(value: string) {
    if (value === "ArrowLeft") dispatch("back");
    if (value.toLowerCase() === "r") dispatch("restart");
    if (value === "Escape") {
      if (commenting) return setCommenting(false);
      if (presenting) {
        present(false);
        if (document.fullscreenElement) void document.exitFullscreen();
      } else if (top?.position) dispatch("close-overlay");
      else close();
    }
  }
  useEffect(() => {
    function handle(e: KeyboardEvent) {
      const shortcut = viewerShortcut(e);
      if (shortcut) key(shortcut);
    }
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  });
  useEffect(() => {
    const current = stage.current?.querySelector<HTMLIFrameElement>("[data-current] iframe");
    current?.focus({ preventScroll: true });
  }, [top?.key, transition]);
  const baseBox = base && layerBox(base, undefined, size, layout);
  const fit = layout === "fit" ? "" : undefined;
  const held = state.held;
  const previous = transition?.from.layers ?? held?.previous;
  const layers = previous
    ? [...previous, ...state.layers.filter((l) => !previous.includes(l))]
    : state.layers;
  const menu = (
    <ViewerMenu
      container={viewer}
      variant={small ? "sheet" : "bar"}
      layout={
        small && base
          ? {
              mode: layout,
              setMode: setLayout,
              viewport: breakpoint ? `${breakpoint} ${base.width}` : String(base.width),
            }
          : undefined
      }
      sharePath={
        devices.some((d) => d.id === state.start)
          ? prototypePath(projectId, boardId, { frameId: state.start, startId: point?.id })
          : null
      }
      commenting={commenting}
      toggleComments={writable ? () => setCommenting(!commenting) : undefined}
      pinned={pinned}
      toggle={() => {
        show(null);
        pin(!pinned);
      }}
      title={point?.name ?? t("viewer.title")}
      subtitle={devices.find((d) => d.id === top?.id)?.title ?? ""}
      points={points}
      selected={point?.id ?? ""}
      back={state.history.length || top?.position || held ? () => dispatch("back") : null}
      restart={() => dispatch("restart")}
      close={close}
      choose={(p) => {
        select(p.id);
        dispatch({ start: p.frameId });
      }}
      present={() => {
        setCommenting(false);
        present(true);
        void document.documentElement.requestFullscreen?.().catch(() => {});
      }}
    />
  );
  return (
    <main ref={setViewer} className="pv" data-theme-scope="dark" aria-label={t("viewer.title")}>
      {chrome && menu}
      {!presenting && small && (
        <Popover
          container={viewer}
          placement="top-end"
          aria-label={t("viewer.controls")}
          trigger={
            <Button className="pv-fab" icon aria-label={t("viewer.controls")}>
              <Icon name="more" />
            </Button>
          }
        >
          {menu}
        </Popover>
      )}
      <div className="pv-stage" ref={stage} data-fit={fit}>
        {base && baseBox && devices.some((d) => d.id === top?.id) ? (
          <div
            className="pv-device"
            data-fit={fit}
            data-mobile={base.width < 600}
            style={{
              width: baseBox.width,
              height: baseBox.height,
              transform: `scale(${baseBox.scale})`,
            }}
          >
            {layers.map((layer) => {
              const device = devices.find((d) => d.id === layer.id);
              if (!device) return null;
              const current = layer === top;
              const interactive = held ? held.previous.at(-1) === layer : current && !transition;
              const incoming = current && !!transition;
              const outgoing =
                transition?.from.layers.at(-1) === layer && !state.layers.includes(layer);
              const { width, height, scale } = layerBox(device, layer.position, baseBox, layout);
              // Incoming and outgoing screens share the device transform during navigation.
              const pageScale = layer.position ? scale : 1;
              const discussionScale = baseBox.scale * pageScale;
              const discussion =
                session && current && interactive && discussionScale > 0
                  ? { session, mode: comments, writable, scale: discussionScale, boardId }
                  : undefined;
              return (
                <div
                  key={layer.key}
                  className="pv-layer"
                  data-layer={layer.key}
                  data-incoming={incoming ? "" : undefined}
                  data-outgoing={outgoing ? "" : undefined}
                  style={{ opacity: incoming && !transition?.ready ? 0 : undefined }}
                  data-position={layer.position}
                  data-current={interactive ? "" : undefined}
                  inert={!interactive}
                  onClick={(e) => {
                    if (e.target !== e.currentTarget || !current) return;
                    if (layer.dismiss) dispatch("close-overlay");
                    else hint();
                  }}
                >
                  <div
                    className="pv-page"
                    style={{ width, height, transform: `scale(${pageScale})` }}
                  >
                    <CommentFrames value={discussion?.mode.context ?? null}>
                      <Screen
                        {...{ project, env, flows, discussion }}
                        device={{ ...device, width, height }}
                        hints={
                          pinned
                            ? "pinned"
                            : flash?.layer === top?.key
                              ? flash?.sequence
                              : undefined
                        }
                        smartRef={(collect) => {
                          if (collect) collectors.current.set(layer.key, collect);
                          else collectors.current.delete(layer.key);
                        }}
                        onEvent={(event) => {
                          if (event.type === "flow:ready") return dispatch({ ready: layer.key });
                          if (!interactive && !(incoming && event.type === "flow:trigger")) return;
                          if (event.type === "flow:miss") return hint();
                          if (event.type === "flow:key") return key(event.key);
                          if (event.type === "flow:end") return dispatch({ end: event.flowId });
                          if (event.type !== "flow:trigger" || held) return;
                          if (commenting) return;
                          const flow = flows.find(
                            (f) => f.id === event.flowId && f.from.frameId === layer.id,
                          );
                          if (!flow || (incoming && flow.trigger !== "after-delay")) return;
                          const target = flow.to;
                          if ("frameId" in target) {
                            if (!devices.some((d) => d.id === target.frameId)) return;
                          } else if (target.action === "url") {
                            const url = externalUrl(target.url);
                            if (url) openExternal(url);
                            return;
                          }
                          dispatch(flow);
                        }}
                      />
                    </CommentFrames>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <p role="alert">{t("viewer.unavailable")}</p>
        )}
      </div>
      {chrome && <ViewerHints />}
      {presenting && (
        <Button
          className="pv-exit"
          variant="ghost"
          aria-label={t("viewer.close")}
          onClick={exitPresentation}
        >
          <Icon name="close" />
        </Button>
      )}
    </main>
  );
}
