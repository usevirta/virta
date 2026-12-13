import {
  BoardId,
  transact,
  type PageId,
  type ProjectDocAccessor,
  type NodeId,
} from "@virta/schema";
import {
  duplicateStateFrame,
  readPageSnapshots,
  readWireframe,
  setFrameSnapshot,
} from "@virta/schema/ops";
import { readPageLabel } from "../../canvas/frame/frame-props";
import { useYValue } from "../../collab/useYValue";
import { RepairPanel } from "../../features/snapshots/RepairPanel";
import { useT } from "../../i18n/hooks";
import { Badge, Icon, Row, RowLabel, RowMeta } from "../../ui";
import type { LeftPanelValue } from "./left-context";

export function ProposalBadge({
  project,
  pageId,
}: {
  project: ProjectDocAccessor;
  pageId: PageId;
}) {
  const t = useT();
  const origin = useYValue(
    project.pages.at(pageId)?.y ?? null,
    () => readPageLabel(project, pageId)?.origin,
    (a, b) => a?.wireframeSectionId === b?.wireframeSectionId && a?.proposalId === b?.proposalId,
  );
  const label = useYValue(origin ? project.boards.y : null, () => {
    if (!origin) return;
    for (const id of project.boards.ids()) {
      const section = project.boards.at(id)?.record("nodes")?.at(origin.wireframeSectionId)?.y;
      if (section)
        return readWireframe(section)?.proposals.find((p) => p.id === origin.proposalId)?.label;
    }
  });
  return label ? (
    <Badge tone="accent" aria-label={t("wireframe.proposalLabel", { label })}>
      <Icon name="wireframe" />
      {label}
    </Badge>
  ) : null;
}

export function PageStates({
  panel,
  pageId,
  frames,
  selected,
  editable,
}: {
  panel: LeftPanelValue;
  pageId: PageId;
  frames: readonly NodeId[];
  selected: readonly NodeId[];
  editable: boolean;
}) {
  const t = useT();
  const { project } = panel;
  const boardId = BoardId.safeParse(panel.boardId).data;
  const snapshots = useYValue(
    project.snapshots.y,
    () => readPageSnapshots(project, pageId),
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
  const nodes = boardId ? project.boards.at(boardId)?.record("nodes") : undefined;
  const shown = useYValue(
    nodes?.y ?? null,
    () => frames.map((id) => nodes?.at(id)?.y.get("snapshotId")),
    (a, b) => a.length === b.length && a.every((id, i) => id === b[i]),
  );
  const source = frames.find((id) => selected.includes(id)) ?? frames[0];
  return (
    <>
      {snapshots?.map((snapshot) => {
        const matches = frames.filter((_, i) => shown?.[i] === snapshot.id);
        const active = matches.find((id) => selected.includes(id));
        const target = active ?? matches[0];
        const steps = snapshot.actions.length;
        function reveal() {
          if (!boardId) return;
          let id = target;
          if (!id && editable && source) {
            transact(project.doc, "user", () => {
              const copy = duplicateStateFrame(project, boardId, source);
              if (copy && setFrameSnapshot(project, boardId, copy.id, snapshot.id)) id = copy.id;
            });
          }
          if (!id) return;
          if (panel.reveal) panel.reveal({ boardId, nodeId: id });
          else panel.selection.set([id]);
        }
        return (
          <Row key={snapshot.id} className="pg-state" active={!!active}>
            <button
              type="button"
              className="lt-main"
              aria-pressed={!!active}
              disabled={!target && (!editable || !source)}
              onClick={reveal}
            >
              <span className={steps ? "pg-dot has-actions" : "pg-dot"} />
              <RowLabel>{snapshot.name}</RowLabel>
            </button>
            {snapshot.repair?.length ? (
              <RepairPanel compact project={project} id={snapshot.id} editable={editable} />
            ) : null}
            <RowMeta>
              {steps ? t("snapshots.steps", { count: steps }) : t("snapshots.empty")}
            </RowMeta>
          </Row>
        );
      })}
      <Row
        as="button"
        className="pg-state pg-record"
        icon="record"
        disabled={!editable || !source || !panel.recordFrame}
        onClick={() => source && panel.recordFrame?.(source)}
      >
        <RowLabel>{t("inspector.record")}</RowLabel>
      </Row>
    </>
  );
}
