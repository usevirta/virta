import {
  can,
  FrameNode,
  type BoardId,
  type NodeId,
  type ProjectDocAccessor,
  type WireframeProposal,
} from "@virta/schema";
import {
  adoptWireframeProposal,
  proposalDeletionReview,
  buildWireframeReadModel,
  frameDataset,
  readBreakpointSettings,
  readPageDatasets,
  readZOrder,
  sameBreakpointSettings,
  type WfNode,
} from "@virta/schema/ops";
import {
  useContext,
  useRef,
  useState,
  useLayoutEffect,
  type ComponentProps,
  type CSSProperties,
} from "react";
import { createCameraStore } from "../../canvas/camera";
import { CameraContext } from "../../canvas/camera-hooks";
import { LivePage } from "../../canvas/frame/LivePage";
import { SvgLayers } from "../../canvas/whiteboard/SvgLayers";
import { SubdocPoolContext } from "../../collab/usePageSource";
import { useYValue } from "../../collab/useYValue";
import { isolatedBoardEdit } from "../../doc/undo";
import { useT } from "../../i18n/hooks";
import { PageLocksContext, usePageLock } from "../../locks/usePageLock";
import { useLeftPanel } from "../../panels/left/left-context";
import { definePanel, openPanel } from "../../shell/panels/registry";
import { Badge, Button, Checkbox, Icon, Popover, Segmented, Spacer, Text } from "../../ui";
import { reviewSources } from "./review-sources";
import "./compare.css";

const ACTIONS = ["archive", "delete"] as const;

type Target = { boardId: BoardId; nodeId: NodeId };
export const openComparison = (target: Target) => openPanel("wireframe.compare", target);
const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const created = (iso: string) =>
  new Intl.DateTimeFormat(document.documentElement.lang || undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(new Date(iso));

function SketchNotes({ node, label }: { node: WfNode; label?: string }) {
  const t = useT();
  const target =
    label ??
    (node.semantic
      ? t(`blocks.labels.${node.semantic}`)
      : node.component?.tag || node.text || t("blocks.annotation.block"));
  return (
    <>
      {node.notes?.map((note, i) => (
        <div className="wf-note" key={i}>
          <Icon name="sticky" size="sm" />
          <span>
            <b>{target}</b> {note}
          </span>
        </div>
      ))}
      {node.children?.map((child) => (
        <SketchNotes key={child.id} node={child} />
      ))}
    </>
  );
}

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
        style={{
          backgroundColor: typeof fill === "string" ? fill : undefined,
          maxWidth: root.w,
        }}
      >
        <SvgLayers entries={entries} project={project} renderHtml={() => null} />
      </svg>
    </CameraContext>
  );
}

function ProposalPage({
  project,
  pageId,
  frame,
  ...rest
}: Omit<ComponentProps<typeof LivePage>, "values">) {
  const values = useYValue(
    project.pages.y,
    () =>
      frameDataset(readPageDatasets(project, pageId), frame?.dataset ?? "wireframe")?.values ??
      null,
    equal,
  );
  return (
    <LivePage {...rest} project={project} pageId={pageId} frame={frame} values={values ?? null} />
  );
}

function CompareView({ boardId, nodeId, close }: Target & { close: () => void }) {
  const t = useT();
  const panel = useLeftPanel()!;
  const { project, pageOps, readOnly } = panel;
  const [showArchived, setShowArchived] = useState(false);
  const [screenKey, setScreen] = useState<string>();
  const [breakpoint, setBreakpoint] = useState<string>();
  const [pending, setPending] = useState<{
    anchor: HTMLButtonElement;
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
  const visible = model.proposals.filter((p) => showArchived || p.status !== "archived");
  const drawn = new Set(screen.sketches.map((item) => item.breakpointId));
  const options = (settings?.breakpoints ?? []).map((option) => ({
    value: option.id,
    label: `${option.name} · ${option.width}`,
    icon: option.width < 768 ? ("mobile" as const) : ("desktop" as const),
    disabled: !drawn.has(option.id),
  }));
  for (const id of drawn) {
    if (!options.some((option) => option.value === id))
      options.push({ value: id, label: t("wireframe.missing"), icon: "desktop", disabled: false });
  }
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
          if (pending) setPending({ ...pending, review });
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
        <Badge tone="accent">
          <Icon name="wireframe" size="sm" />
          {model.section.name}
        </Badge>
        <Segmented
          className="wf-compare-seg wf-compare-keys"
          aria-label={t("wireframe.kinds.screen")}
          value={screen.key}
          onValueChange={setScreen}
          options={model.screens.map((s) => ({ value: s.key, label: s.key }))}
        />
        <Segmented
          className="wf-compare-seg"
          aria-label={t("blocks.screen.breakpoint")}
          value={sketch.breakpointId}
          onValueChange={setBreakpoint}
          options={options}
        />
        <Spacer />
        {model.proposals.some((p) => p.status === "archived") && (
          <Checkbox
            checked={showArchived}
            onChange={(event) => setShowArchived(event.target.checked)}
          >
            {t("wireframe.showArchived")}
          </Checkbox>
        )}
        {failed && <span role="alert">{t("wireframe.changed")}</span>}
      </div>
      <div className="wf-comparisons" style={{ "--n": visible.length + 1 } as CSSProperties}>
        <section className="wf-col wf-col--sketch">
          <div className="wf-col-head">
            <span className="wf-letter">
              <Icon name="wireframe" size="sm" />
            </span>
            <div className="wf-col-title">
              <b>{t("wireframe.sketch")}</b>
              <small>
                {screen.key}
                {bp ? ` · ${bp.name} ${bp.width}` : ""}
              </small>
            </div>
            <Spacer />
            <Button
              icon
              size="sm"
              variant="ghost"
              aria-label={t("wireframe.show")}
              tip={t("wireframe.show")}
              onClick={() => {
                close();
                if (panel.reveal) panel.reveal({ boardId, nodeId: sketch.root.id });
                else panel.selection.set([sketch.root.id]);
              }}
            >
              <Icon name="target" />
            </Button>
          </div>
          <div className="live-page wf-live" inert>
            <Sketch project={project} boardId={boardId} root={sketch.root} />
          </div>
          <SketchNotes node={sketch.root} label={screen.key} />
        </section>
        {visible.map((proposal) => {
          const title = t("wireframe.proposalLabel", { label: proposal.label });
          const pageId = proposal.pages.find((p) => p.screenKey === screen.key)?.pageId;
          const frame = data?.frames.find(
            (f) => f.pageId === pageId && f.viewport.breakpointId === bp?.id,
          );
          return (
            <section className="wf-col" data-status={proposal.status} key={proposal.id}>
              <div className="wf-col-head">
                <span className="wf-letter">{proposal.label}</span>
                <div className="wf-col-title">
                  <b>{title}</b>
                  <small>{created(proposal.createdAt)}</small>
                </div>
                <Badge
                  tone={
                    proposal.status === "active"
                      ? "accent"
                      : proposal.status === "adopted"
                        ? "success"
                        : undefined
                  }
                >
                  {t(`wireframe.status.${proposal.status}`)}
                </Badge>
                <Spacer />
                {editable && proposal.status === "active" && (
                  <Button
                    size="sm"
                    variant="primary"
                    aria-label={t("wireframe.adoptLabel", { label: proposal.label })}
                    aria-haspopup={active.length > 1 ? "dialog" : undefined}
                    aria-expanded={
                      active.length > 1 ? pending?.chosen.id === proposal.id : undefined
                    }
                    disabled={!pageId || !bp}
                    onClick={(event) => {
                      setFailed(false);
                      if (active.length === 1) adopt(proposal, model.proposals, "archive");
                      else {
                        setAction("archive");
                        setChanged(false);
                        setPending({
                          anchor: event.currentTarget,
                          chosen: proposal,
                          reviewed: model.proposals,
                          review: proposalDeletionReview(project, model.proposals, proposal.id),
                        });
                      }
                    }}
                  >
                    <Icon name="check" />
                    {t("wireframe.adopt")}
                  </Button>
                )}
              </div>
              {pageId && bp ? (
                <ProposalPage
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
        <Popover
          open
          anchor={pending.anchor}
          placement="bottom-end"
          className="wf-adopt"
          title={t("wireframe.adoptTitle", { label: pending.chosen.label })}
          onOpenChange={(open) => {
            if (!open) setPending(undefined);
          }}
        >
          <fieldset>
            <legend>{t("wireframe.others")}</legend>
            {ACTIONS.map((choice) => (
              <label key={choice}>
                <input
                  type="radio"
                  name="proposal-action"
                  value={choice}
                  checked={action === choice}
                  onChange={() => setAction(choice)}
                />
                <span>
                  <b>{t(`wireframe.${choice}`)}</b>
                  <small>{t(`wireframe.${choice}Hint`)}</small>
                </span>
              </label>
            ))}
          </fieldset>
          {changed && <p role="alert">{t("wireframe.pagesChanged")}</p>}
          {locks && lease.lockedBy && <p role="alert">{t("viewer.unavailable")}</p>}
          <div className="wf-row">
            <Button
              onClick={() => {
                setPending(undefined);
                pending.anchor.focus();
              }}
            >
              {t("wireframe.cancelAdoption")}
            </Button>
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
          </div>
        </Popover>
      )}
    </div>
  );
}

definePanel<Target>({
  id: "wireframe.compare",
  titleKey: "wireframe.compareTitle",
  icon: "wireframe",
  placement: "page",
  component: function Comparison({ params, close }) {
    const panel = useLeftPanel();
    return panel && params ? <CompareView key={params.nodeId} {...params} close={close} /> : null;
  },
});
