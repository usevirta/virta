import {
  can,
  FrameNode,
  type BoardId,
  type NodeId,
  type PageId,
  type ProjectDocAccessor,
  type WireframeProposal,
} from "@virta/schema";
import {
  adoptWireframeProposal,
  proposalDeletionReview,
  buildWireframeReadModel,
  frameDataset,
  AUTO_FRAME_HEIGHT,
  readBreakpointSettings,
  readPageDatasets,
  readZOrder,
  sameBreakpointSettings,
  type WfNode,
} from "@virta/schema/ops";
import { useContext, useRef, useState, useLayoutEffect } from "react";
import { createCameraStore } from "../../canvas/camera";
import { CameraContext } from "../../canvas/camera-hooks";
import { useFrameEnv } from "../../canvas/frame/frame-env";
import { readFramePage, sameFramePage } from "../../canvas/frame/frame-props";
import { FrameView } from "../../canvas/frame/FrameView";
import { useFrameTokenAttributes, useTokenSheet } from "../../canvas/frame/useTokenSheet";
import { SvgLayers } from "../../canvas/whiteboard/SvgLayers";
import { SubdocPoolContext } from "../../collab/usePageSource";
import { useYValue } from "../../collab/useYValue";
import { isolatedBoardEdit } from "../../doc/undo";
import { useT } from "../../i18n/hooks";
import { PageLocksContext, usePageLock } from "../../locks/usePageLock";
import { useLeftPanel } from "../../panels/left/left-context";
import { definePanel, openPanel } from "../../shell/panels/registry";
import { Badge, Button, Icon, Modal, Segmented, Select, Skeleton, Text } from "../../ui";
import { useTailwindCss } from "../tailwind/useTailwindCss";
import { reviewSources } from "./review-sources";
import "./compare.css";

type Target = { boardId: BoardId; nodeId: NodeId };
export const openComparison = (target: Target) => openPanel("wireframe.compare", target);
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function Sketch({
  project,
  boardId,
  root,
}: {
  project: ProjectDocAccessor;
  boardId: BoardId;
  root: WfNode;
}) {
  const [camera] = useState(() => createCameraStore());
  const nodes = project.boards.at(boardId)?.record("nodes");
  const source = nodes?.at(root.id)?.y;
  const ids = new Set<NodeId>();
  function visit(item: WfNode) {
    ids.add(item.id);
    item.children?.forEach(visit);
  }
  visit(root);
  const entries = readZOrder(project, boardId).flatMap((id) => {
    const node = ids.has(id) && nodes?.at(id)?.y;
    return node ? [{ id, source: node, type: node.get("type") }] : [];
  });
  const fill = source?.get("fill");
  return (
    <CameraContext value={camera}>
      <svg
        viewBox={`${Number(source?.get("x"))} ${Number(source?.get("y"))} ${root.w} ${root.h}`}
        style={{ backgroundColor: typeof fill === "string" ? fill : undefined }}
      >
        <SvgLayers entries={entries} project={project} renderHtml={() => null} />
      </svg>
    </CameraContext>
  );
}

function LivePage({
  project,
  pageId,
  width,
  height,
  title,
  frame,
}: {
  project: ProjectDocAccessor;
  pageId: PageId;
  width: number;
  height: number | undefined;
  title: string;
  frame: FrameNode | undefined;
}) {
  const t = useT();
  const env = useFrameEnv(true);
  const page = useYValue(project.pages.y, () => readFramePage(project, pageId), sameFramePage);
  const values = useYValue(
    project.pages.y,
    () =>
      frameDataset(readPageDatasets(project, pageId), frame?.dataset ?? "wireframe")?.values ??
      null,
    equal,
  );
  const sheet = useTokenSheet(project);
  const attributes = useFrameTokenAttributes(project, frame?.modes);
  const tailwind = useTailwindCss(project);
  const container = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);
  const [measured, setMeasured] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setScale(entry.contentRect.width / width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [width]);
  const h = height ?? measured ?? frame?.h ?? AUTO_FRAME_HEIGHT;
  return (
    <div ref={container} className="wf-live" style={{ height: h * scale }}>
      {!page || env === "failed" ? (
        <Text>{t("viewer.unavailable")}</Text>
      ) : !env ? (
        <Skeleton label={title} />
      ) : (
        <div
          style={{ width, height: h, transform: `scale(${scale})`, transformOrigin: "top left" }}
        >
          <FrameView
            project={project}
            env={env}
            sourceDocId={page.sourceDocId}
            meta={page.meta}
            dataset={values ?? null}
            tokensCss={sheet.css}
            htmlAttributes={attributes}
            tailwindCss={tailwind.css}
            snapshot={
              page.deterministic ? { seed: pageId, deterministic: true, actions: [] } : undefined
            }
            width={width}
            height={h}
            title={title}
            onState={(state) => setMeasured(state.height)}
          />
        </div>
      )}
    </div>
  );
}

function CompareView({ boardId, nodeId, close }: Target & { close: () => void }) {
  const t = useT();
  const panel = useLeftPanel()!;
  const { project, pageOps, readOnly } = panel;
  const [screenKey, setScreen] = useState<string>();
  const [breakpoint, setBreakpoint] = useState<string>();
  const [pending, setPending] = useState<{
    chosen: WireframeProposal;
    reviewed: WireframeProposal[];
    review: ReturnType<typeof proposalDeletionReview>;
  }>();
  const pool = useContext(SubdocPoolContext);
  const locks = useContext(PageLocksContext);
  // All choices contend for the same lease while the confirmation is open.
  const sharedSource = pending?.reviewed
    .filter((p) => p.status === "active")
    .flatMap((p) => p.pages)
    .map(({ pageId }) => project.pages.at(pageId)?.get("sourceDocId"))
    .find((id) => id !== undefined);
  const lease = usePageLock(sharedSource ?? null, !!locks && !!pending);
  const [changed, setChanged] = useState(false);
  const sourcesCurrent = useRef<() => boolean>(() => false);
  useLayoutEffect(() => {
    if (!pending || !pool) return;
    const review = reviewSources(pool, pending.review.sources);
    sourcesCurrent.current = review.current;
    return () => {
      sourcesCurrent.current = () => false;
      review.release();
    };
  }, [pool, pending]);
  const [action, setAction] = useState<"archive" | "delete">("archive");
  const [failed, setFailed] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const settings = useYValue(
    project.meta.y,
    () => readBreakpointSettings(project),
    sameBreakpointSettings,
  );
  const nodes = project.boards.at(boardId)?.record("nodes");
  const data = useYValue(
    nodes?.y ?? null,
    () => {
      try {
        const model = buildWireframeReadModel(project, nodeId, { boardId });
        const frames =
          nodes?.ids().flatMap((id) => {
            if (nodes.at(id)?.y.get("type") !== "frame") return [];
            const frame = FrameNode.safeParse(nodes.get(id)).data;
            return frame && frame.snapshotId === null ? [frame] : [];
          }) ?? [];
        return { model, frames };
      } catch {
        return null;
      }
    },
    equal,
  );
  const model = data?.model;
  const screen = model?.screens.find((s) => s.key === screenKey) ?? model?.screens[0];
  const sketch = screen?.sketches.find((s) => s.breakpointId === breakpoint) ?? screen?.sketches[0];
  const bp = settings?.breakpoints.find((b) => b.id === sketch?.breakpointId);
  if (!model || !screen || !sketch) return <p role="alert">{t("viewer.unavailable")}</p>;
  const active = model.proposals.filter((p) => p.status === "active");
  const editable = !readOnly && can(pageOps.role, "editProject");
  function adopt(
    chosen: WireframeProposal,
    reviewed: WireframeProposal[],
    others: "archive" | "delete",
  ) {
    if (!editable) return;
    try {
      if (pending && locks && (!lease.holdsLock || !lease.canWriteNow()))
        throw new Error("Lease lost");
      if (others === "delete") {
        const review = proposalDeletionReview(project, reviewed, chosen.id);
        if (!pending || review.revision !== pending.review.revision || !sourcesCurrent.current()) {
          setChanged(true);
          setPending({ chosen, reviewed, review });
          return;
        }
      }
      isolatedBoardEdit(project, () =>
        adoptWireframeProposal(
          { project, role: pageOps.role },
          boardId,
          nodeId,
          chosen.id,
          reviewed,
          others,
          pending?.review.revision,
        ),
      );
      close();
    } catch {
      setPending(undefined);
      setFailed(true);
    }
  }
  return (
    <div className="wf-compare">
      <div className="wf-row wf-compare-bar">
        <Badge>
          <Icon name="wireframe" size="sm" />
          {model.section.name}
        </Badge>
        <Select
          aria-label={t("wireframe.kinds.screen")}
          value={screen.key}
          onChange={(event) => setScreen(event.target.value)}
        >
          {model.screens.map((s) => (
            <option key={s.key} value={s.key}>
              {s.key}
            </option>
          ))}
        </Select>
        <Select
          aria-label={t("blocks.screen.breakpoint")}
          value={sketch.breakpointId}
          onChange={(event) => setBreakpoint(event.target.value)}
        >
          {screen.sketches.map(({ breakpointId }) => {
            const option = settings?.breakpoints.find((b) => b.id === breakpointId);
            return (
              <option key={breakpointId} value={breakpointId}>
                {option ? `${option.name} · ${option.width}` : t("wireframe.missing")}
              </option>
            );
          })}
        </Select>
        {failed && <span role="alert">{t("wireframe.changed")}</span>}
      </div>
      <div className="wf-comparisons">
        <section>
          <div className="wf-row">
            <Badge tone="accent">{t("wireframe.section")}</Badge>
          </div>
          <div className="wf-live" inert>
            <Sketch project={project} boardId={boardId} root={sketch.root} />
          </div>
        </section>
        {active.map((proposal) => {
          const title = t("wireframe.proposalLabel", { label: proposal.label });
          const pageId = proposal.pages.find((p) => p.screenKey === screen.key)?.pageId;
          const frame = data?.frames.find(
            (f) => f.pageId === pageId && f.viewport.breakpointId === bp?.id,
          );
          return (
            <section key={proposal.id}>
              <div className="wf-row">
                <strong>{title}</strong>
                {editable && (
                  <Button
                    size="sm"
                    variant="primary"
                    aria-label={t("wireframe.adoptLabel", { label: proposal.label })}
                    disabled={!pageId || !bp}
                    onClick={(event) => {
                      trigger.current = event.currentTarget;
                      setFailed(false);
                      if (active.length === 1) adopt(proposal, model.proposals, "archive");
                      else {
                        setAction("archive");
                        setChanged(false);
                        setPending({
                          chosen: proposal,
                          reviewed: model.proposals,
                          review: proposalDeletionReview(project, model.proposals, proposal.id),
                        });
                      }
                    }}
                  >
                    {t("wireframe.adopt")}
                  </Button>
                )}
              </div>
              {pageId && bp ? (
                <LivePage
                  key={JSON.stringify([pageId, bp.id])}
                  project={project}
                  frame={frame}
                  pageId={pageId}
                  width={bp.width}
                  height={bp.height}
                  title={title}
                />
              ) : (
                <Text>{t("viewer.unavailable")}</Text>
              )}
            </section>
          );
        })}
      </div>
      {pending && (
        <Modal
          open
          size="sm"
          finalFocus={trigger}
          title={t("wireframe.adoptTitle", { label: pending.chosen.label })}
          description={t("wireframe.others")}
          onOpenChange={(open) => {
            if (!open) setPending(undefined);
          }}
          footer={
            <>
              <Button onClick={() => setPending(undefined)}>{t("wireframe.cancelAdoption")}</Button>
              <Button
                variant={action === "delete" ? "danger" : "primary"}
                disabled={
                  !editable ||
                  (!!locks && (!lease.holdsLock || !lease.canWrite)) ||
                  (action === "delete" && !pool)
                }
                onClick={() => adopt(pending.chosen, pending.reviewed, action)}
              >
                {action === "delete" ? t("wireframe.confirmDelete") : t("wireframe.confirmArchive")}
              </Button>
            </>
          }
        >
          <Segmented
            block
            aria-label={t("wireframe.others")}
            value={action}
            onValueChange={setAction}
            options={[
              { value: "archive", label: t("wireframe.archive") },
              { value: "delete", label: t("wireframe.delete") },
            ]}
          />
          {changed && <p role="alert">{t("wireframe.pagesChanged")}</p>}
          {locks && lease.lockedBy && <p role="alert">{t("viewer.unavailable")}</p>}
          <p aria-live="polite">
            {action === "delete" ? t("wireframe.deleteHint") : t("wireframe.archiveHint")}
          </p>
        </Modal>
      )}
    </div>
  );
}

definePanel<Target>({
  id: "wireframe.compare",
  titleKey: "wireframe.compare",
  icon: "wireframe",
  placement: "page",
  component: function Comparison({ params, close }) {
    const panel = useLeftPanel();
    return panel && params ? <CompareView key={params.nodeId} {...params} close={close} /> : null;
  },
});
