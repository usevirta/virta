import { SNAPSHOT_ENGINE_UNAVAILABLE } from "@virta/runtime/protocol";
import { BoardId, can } from "@virta/schema";
import {
  readWireframe,
  saveRecordedState,
  frameDataset,
  readPageDatasets,
  type PageDataset,
} from "@virta/schema/ops";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useYValue } from "../../collab/useYValue";
import { saveRecordingDuplicate } from "../../doc/undo";
import { ElementDrag } from "../../editor/visual/ElementDrag";
import { INSPECTED_PROPERTIES } from "../../editor/visual/inspected";
import { InstanceDropLayer } from "../../editor/visual/InstanceDropLayer";
import { useCommentFrame } from "../../features/comments/CommentMode";
import { QuickStateMenu } from "../../features/snapshots/QuickStateMenu";
import { RecorderPanel } from "../../features/snapshots/recorder/RecorderPanel";
import { RepairPanel } from "../../features/snapshots/RepairPanel";
import { useTailwindCss } from "../../features/tailwind/useTailwindCss";
import { useT } from "../../i18n/hooks";
import { useHoldsPageLock, usePageLockHolder } from "../../locks/usePageLock";
import { useLeftPanel } from "../../panels/left/left-context";
import { Badge, Icon, Tooltip, cx } from "../../ui";
import { usePrototype } from "../prototype/prototype-store";
import { AUTO_HEIGHT_WRITE_DELAY_MS, autoHeightToWrite, writeAutoHeight } from "./auto-height";
import { ElementOutline, selectedRect } from "./ElementOutline";
import { retrySnapshotEngine } from "./engine-refresh";
import { useFrameEnv } from "./frame-env";
import { useFrameModeOf } from "./frame-mode";
import {
  readBreakpointName,
  readFramePage,
  readFrameProps,
  readPageLabel,
  readSnapshotName,
  readSnapshotReplay,
  sameFramePage,
  sameFrameProps,
  samePageLabel,
  sameSnapshotReplay,
} from "./frame-props";
import { FrameBadges } from "./FrameBadges";
import { FrameLabel } from "./FrameLabel";
import { FrameView } from "./FrameView";
import { GridOverlay } from "./GridOverlay";
import { useInspectTokensWanted } from "./inspect-demand";
import { repairToWrite, writeSnapshotRepair } from "./snapshot-repair";
import { SpacingOverlay } from "./SpacingOverlay";
import {
  appearanceKey,
  thumbnailCache,
  useFrameThumbnail,
  useThumbnailScope,
  type ThumbnailSlot,
} from "./thumbnail-cache";
import { useServerThumbnail } from "./useServerThumbnail";
import { useFrameTokenAttributes, useTokenSheet } from "./useTokenSheet";
import { useFrameVirtualization } from "./virtualizer";
import type {
  FrameDocumentInput,
  FrameHostState,
  InspectTarget,
  SelectedElement,
} from "./FrameHost";
import type { NodeRendererProps } from "../nodes/registry";
import type { FrameSnapshot } from "@virta/render/parts";
import "./frame.css";

const storeThumbnail = (slot: ThumbnailSlot, image: string, input: FrameDocumentInput) => {
  void thumbnailCache.put(slot, input, image);
};

const INITIAL_STATE: FrameHostState = {
  height: null,
  capped: false,
  errors: [],
  suppressed: 0,
  navigated: false,
  rects: null,
};

const sameDataset = (a: PageDataset | null, b: PageDataset | null) =>
  a === b || (a !== null && b !== null && JSON.stringify(a) === JSON.stringify(b));

const noopSubscribe = () => () => undefined;

/** Below this width the label shows a phone icon, otherwise a desktop one. */
const MOBILE_WIDTH = 768;

/**
 * A frame (03 · Frame): the page rendered live in a sandboxed iframe at the frame viewport, with
 * the label `page · snapshot · breakpoint` and its badges above it. Auto height follows the
 * measured document (see `auto-height.ts` for who writes it); `clip` cuts content outside the
 * frame, otherwise a fixed-height frame lets it show below. Frames that are not live (see
 * `virtualizer.ts`) show their latest thumbnail instead while on screen (`thumbnail-cache.ts`).
 */
export function FrameNode({ id, box, node, project }: NodeRendererProps) {
  const t = useT("common");
  const props = useYValue(node, () => readFrameProps(node), sameFrameProps) ?? null;
  const pageLabel =
    useYValue(project.pages.y, () => readPageLabel(project, box.pageId), samePageLabel) ?? null;
  const page =
    useYValue(project.pages.y, () => readFramePage(project, box.pageId), sameFramePage) ?? null;
  const snapshotName =
    useYValue(project.snapshots.y, () => readSnapshotName(project, props?.snapshotId ?? null)) ??
    null;
  const breakpointName =
    useYValue(project.meta.y, () => readBreakpointName(project, props?.viewport.breakpointId)) ??
    null;
  // Template pages (03 · Template pages): the dataset the frame chose, or the page's first.
  const chosen = useYValue(node, () => {
    const value = node.get("dataset");
    return typeof value === "string" ? value : undefined;
  });
  const dataset =
    useYValue(
      project.pages.y,
      () => (box.pageId ? frameDataset(readPageDatasets(project, box.pageId), chosen) : null),
      sameDataset,
    ) ?? null;
  const sourceDocId = page?.sourceDocId ?? null;
  const lockedBy = usePageLockHolder(sourceDocId);
  const holdsLock = useHoldsPageLock(sourceDocId);
  const [state, setState] = useState<FrameHostState>(INITIAL_STATE);
  const panel = useLeftPanel();
  const selection = panel?.selection;
  const selected = useSyncExternalStore(selection?.subscribe ?? noopSubscribe, () =>
    selection?.has(id),
  );
  const boardId = BoardId.safeParse(panel?.boardId).data;
  const origin = pageLabel?.origin;
  const section =
    origin &&
    boardId &&
    project.boards.at(boardId)?.record("nodes")?.at(origin.wireframeSectionId)?.y;
  const proposal = useYValue(
    section ?? null,
    () => section && readWireframe(section)?.proposals.find((p) => p.id === origin?.proposalId),
    (a, b) => a?.label === b?.label && a?.status === b?.status,
  );
  const adopted = proposal?.status === "adopted";
  const role = panel?.pageOps?.role;
  const editable = !!panel && !panel.readOnly && !!role && can(role, "editProject");
  const { store: modes, mode, element, pick, recorder } = useFrameModeOf(id);
  // The selected element's rendered state feeds the Design tab panels (editor/visual).
  const inspectVid = mode === "edit" ? (element?.vid ?? null) : null;
  const tokens = useInspectTokensWanted();
  const inspect = useMemo<InspectTarget | null>(
    () =>
      inspectVid === null ? null : { vid: inspectVid, properties: INSPECTED_PROPERTIES, tokens },
    [inspectVid, tokens],
  );
  // The Prototype tab draws arrows from elements: their rects are kept and reported while it is open.
  const prototype = usePrototype();
  const comments = useCommentFrame(id);
  const rects = state.rects;
  useEffect(() => {
    if (rects !== null) prototype.store?.reportRects(id, rects);
  }, [prototype.store, id, rects]);

  const viewport = props?.viewport ?? null;
  const auto = viewport?.height === "auto";
  const cardHeight = auto ? (state.height ?? box.h) : box.h;
  const fixedHeight = viewport && viewport.height !== "auto" ? viewport.height : cardHeight;
  const clip = props?.clip ?? true;
  const iframeHeight = auto || clip ? fixedHeight : Math.max(fixedHeight, state.height ?? 0);
  const renderable = page !== null && viewport !== null;
  // What the frame paints: an unclipped frame shows its iframe beyond the card. The node rotates
  // around the center of its box.
  const { live: virtualLive, visible } = useFrameVirtualization(
    id,
    {
      x: box.x,
      y: box.y,
      w: clip ? box.w : Math.max(box.w, viewport?.width ?? 0),
      h: clip ? cardHeight : Math.max(cardHeight, iframeHeight),
      rotation: box.rotation,
      origin: { x: box.x + box.w / 2, y: box.y + box.h / 2 },
    },
    renderable,
  );
  const live = virtualLive || (!!recorder && editable);
  const env = useFrameEnv(live && renderable);
  const running = live && renderable && env !== null && env !== "failed";
  // What the runtime reported, only while it runs: an unloaded frame leaves nothing behind.
  const inspected = running ? (state.inspected ?? null) : null;
  useEffect(() => {
    modes?.setInspected(id, inspected);
  }, [modes, id, inspected]);
  // The padding and margin of the selected element, once the runtime reported them.
  const spacing =
    mode === "edit" && element && inspected?.vid === element.vid ? inspected.info : null;
  const spacingRect = spacing && element ? selectedRect(element, state.rects) : null;

  // What the thumbnail shows, for the signed-in user and this project; none for a frame without a
  // page or outside an editor session.
  const scope = useThumbnailScope();
  const pageId = renderable ? box.pageId : undefined;
  const snapshotId = props?.snapshotId ?? null;
  const viewportWidth = viewport?.width ?? 0;
  const viewportHeight = viewport?.height ?? "auto";
  const datasetName = dataset?.name;
  // The project's token sheet and the modes this frame shows (08 · CSS generation).
  const { css: tailwindCss } = useTailwindCss(project);
  const tokenSheet = useTokenSheet(project);
  const tokenAttributes = useFrameTokenAttributes(project, props?.modes);
  // Without tokens the slot keeps the key it had before tokens existed.
  const appearance =
    !tailwindCss && tokenSheet.css === "" && Object.keys(tokenAttributes).length === 0
      ? undefined
      : appearanceKey(tokenSheet.css + tailwindCss, tokenAttributes);
  const slot = useMemo<ThumbnailSlot | null>(
    () =>
      pageId === undefined || scope === null
        ? null
        : {
            ...scope,
            pageId,
            snapshotId,
            viewport: { width: viewportWidth, height: viewportHeight },
            ...(datasetName === undefined ? {} : { dataset: datasetName }),
            ...(appearance === undefined ? {} : { appearance }),
          },
    [scope, pageId, snapshotId, viewportWidth, viewportHeight, datasetName, appearance],
  );
  // The snapshot replayed after every load (05 · Execution): the frame's own, or the default
  // state's empty one on a deterministic page, seeded by the page.
  const replay =
    useYValue(
      project.snapshots.y,
      () => readSnapshotReplay(project, snapshotId, pageId),
      sameSnapshotReplay,
    ) ?? null;
  const [contextTarget, setContextTarget] = useState<{
    element: SelectedElement;
    snapshotId: typeof snapshotId;
    pageId: typeof pageId;
  } | null>(null);
  const deterministic = page?.deterministic ?? false;
  const replayActions = replay?.actions ?? null;
  const snapshot = useMemo<FrameSnapshot | undefined>(() => {
    if (snapshotId !== null && replayActions !== null)
      return { seed: snapshotId, deterministic, actions: replayActions };
    if (deterministic && pageId !== undefined) return { seed: pageId, deterministic, actions: [] };
    return undefined;
  }, [snapshotId, replayActions, deterministic, pageId]);

  // Repairs found by the replay go to the snapshot, written by the lock holder only.
  const snapshotResult = state.snapshot ?? null;
  // The engine named by the manifest did not load (replaced by a rebuild or a deployment): the
  // manifest is fetched again, a few times while the frame still fails, and a new engine reloads
  // the frames.
  const engineFailed = snapshotResult?.failure?.reason === SNAPSHOT_ENGINE_UNAVAILABLE;
  useEffect(() => (engineFailed ? retrySnapshotEngine() : undefined), [engineFailed]);
  useEffect(() => {
    if (recorder || !holdsLock || snapshotResult === null || snapshotId === null || replay === null)
      return;
    const write = repairToWrite(snapshotResult, snapshotId, replay);
    if (write) writeSnapshotRepair(project, snapshotId, write.repair);
  }, [recorder, holdsLock, snapshotResult, snapshotId, replay, project]);

  // Loaded and kept in memory only while it is what the frame shows on screen.
  const visibleSlot = visible && !live ? slot : null;
  const localThumbnail = useFrameThumbnail(visibleSlot);
  const serverThumbnail = useServerThumbnail(localThumbnail ? null : visibleSlot, id);
  const thumbnail = localThumbnail ?? serverThumbnail;

  // Only the lock holder stores the measured height (auto-height.ts).
  const heightToWrite = auto && holdsLock ? autoHeightToWrite(state.height, box.h) : null;
  useEffect(() => {
    if (heightToWrite === null) return;
    const timer = setTimeout(() => {
      writeAutoHeight(node, heightToWrite);
    }, AUTO_HEIGHT_WRITE_DELAY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [node, heightToWrite]);

  const pageName = pageLabel?.name ?? box.name ?? t("canvas.frame.untitled");
  const width = viewport ? Math.round(viewport.width) : Math.round(box.w);
  const viewportLabel = breakpointName
    ? t("canvas.frame.breakpoint", { name: breakpointName, width })
    : t("canvas.frame.customViewport", { width });
  const icon = pageLabel?.kind === "email" ? "mail" : width < MOBILE_WIDTH ? "mobile" : "desktop";

  const renderView = (
    preview?: FrameSnapshot,
    stopping = false,
    receive?: (state: FrameHostState) => void,
  ) =>
    page && viewport && env && env !== "failed" ? (
      <FrameView
        env={env}
        project={project}
        sourceDocId={page.sourceDocId}
        meta={page.meta}
        allowFrames={page.allowFrames === true}
        dataset={dataset?.values ?? null}
        snapshot={preview}
        stopRequested={stopping}
        tokensCss={tokenSheet.css}
        tailwindCss={tailwindCss}
        htmlAttributes={tokenAttributes}
        width={viewport.width}
        height={iframeHeight}
        title={t("canvas.frame.title", { name: pageName })}
        onState={(next) => {
          setState(next);
          receive?.(next);
        }}
        thumbnailSlot={recorder ? null : slot}
        onThumbnail={storeThumbnail}
        mode={mode}
        pick={pick}
        onElementSelected={(selected) => {
          modes?.selectElement(id, selected);
          setContextTarget(selected.menu ? { element: selected, snapshotId, pageId } : null);
        }}
        onEscape={() => modes?.exit()}
        commentRef={comments.register}
        trackRects={prototype.state.active || comments.track}
        inspect={inspect}
      />
    ) : null;
  return (
    <div
      className={cx("nd-frame", recorder && "nd-frame--recording")}
      style={auto ? { height: cardHeight } : undefined}
    >
      <FrameLabel
        icon={icon}
        page={pageName}
        snapshot={snapshotName ?? t("canvas.frame.defaultState")}
        viewport={viewportLabel}
        selected={selected === true}
      >
        {!recorder &&
        snapshotId &&
        replay &&
        (replay.repair?.length || snapshotResult?.failure?.actionIndex != null) ? (
          <RepairPanel
            key={snapshotId}
            project={project}
            id={snapshotId}
            editable={editable}
            broken={
              snapshotResult?.snapshot.seed === snapshotId &&
              JSON.stringify(replay.actions) === JSON.stringify(snapshotResult.snapshot.actions)
                ? snapshotResult.failure?.actionIndex
                : null
            }
          />
        ) : null}
        {proposal && (
          <Tooltip
            placement="top"
            content={t(
              origin?.detached ? "wireframe.proposalDetached" : "wireframe.proposalOrigin",
            )}
          >
            <Badge
              className="fr-badge"
              tone={adopted ? "success" : "accent"}
              tabIndex={0}
              role="img"
              aria-label={t("wireframe.proposalLabel", { label: proposal.label })}
            >
              <Icon name={adopted ? "checkCircle" : "wireframe"} />
              <span className="fr-badge__t">
                {proposal.label}
                {adopted && ` · ${t("wireframe.status.adopted")}`}
              </span>
            </Badge>
          </Tooltip>
        )}
        {mode === "edit" && holdsLock ? (
          <span
            className="lk-badge lk-badge--mine"
            role="img"
            aria-label={t("canvas.frameMode.lockHeld")}
          >
            <Icon name="lock" />
            <span className="lk-badge__t">{t("locks.mine")}</span>
          </span>
        ) : null}
        <FrameBadges
          lockedBy={lockedBy}
          errors={state.errors}
          suppressed={state.suppressed}
          capped={auto && state.capped}
          unavailable={env === "failed"}
          navigated={state.navigated}
          snapshotFailure={snapshotResult?.failure ?? null}
        />
      </FrameLabel>
      <div className={cx("nd-frame__body", !clip && "nd-frame__body--overflow")}>
        {live && page && viewport && env !== null && env !== "failed" ? (
          recorder && editable && boardId && pageId ? (
            <RecorderPanel
              key={pageId}
              initial={snapshot}
              deterministic={deterministic}
              frameName={pageName}
              baseName={snapshotName ?? t("snapshots.default")}
              close={() => modes?.exit()}
              save={(name, actions, savedId) => {
                const persist = () =>
                  saveRecordedState(
                    project,
                    boardId,
                    id,
                    pageId,
                    name,
                    actions,
                    recorder === "duplicate",
                    savedId,
                  );
                const saved =
                  recorder === "duplicate"
                    ? saveRecordingDuplicate(project, id, persist)
                    : persist();
                if (saved) {
                  modes?.finishRecording();
                  panel?.selection.set([saved]);
                }
                return saved !== null;
              }}
            >
              {renderView}
            </RecorderPanel>
          ) : (
            renderView(snapshot)
          )
        ) : thumbnail && viewport ? (
          <img
            className="fr-thumb"
            src={thumbnail}
            alt=""
            draggable={false}
            style={{ width: viewport.width, height: iframeHeight }}
          />
        ) : null}
        {mode === "edit" &&
          editable &&
          boardId &&
          pageId &&
          element &&
          contextTarget?.element === element &&
          contextTarget.pageId === pageId &&
          contextTarget.snapshotId === snapshotId && (
            <QuickStateMenu
              project={project}
              boardId={boardId}
              frameId={id}
              pageId={pageId}
              snapshotId={replay ? snapshotId : null}
              element={element}
            />
          )}
        {props?.gridOverlay && viewport ? (
          <GridOverlay
            project={project}
            styleId={props.gridOverlay}
            modes={props.modes}
            width={viewport.width}
            height={iframeHeight}
          />
        ) : null}
        {spacing && spacingRect ? (
          <SpacingOverlay rect={spacingRect} styles={spacing.styles} />
        ) : null}
        {mode === "edit" && holdsLock && sourceDocId !== null ? (
          <InstanceDropLayer
            frameId={id}
            project={project}
            sourceDocId={sourceDocId}
            rects={state.rects}
          />
        ) : null}
        {mode === "edit" && element ? (
          holdsLock && element.vid !== null ? (
            <ElementDrag element={element} rects={state.rects} />
          ) : (
            <ElementOutline element={element} rects={state.rects} readOnly={!holdsLock} />
          )
        ) : null}
      </div>
    </div>
  );
}
