import {
  BoardId,
  FlowId,
  FrameNode,
  SnapshotId,
  type NodeId,
  type ProjectDocAccessor,
} from "@virta/schema";
import { readFlow, readSnapshot } from "@virta/schema/ops";
import { findOrphanedRefs, orphanRefKey, type OrphanedRef } from "@virta/schema/vid";
import { useMemo } from "react";
import { useYValue, type YObservable } from "../../collab/useYValue";
import { dismissOrphanedRef, orphanRegistry, usePageOrphans } from "../../doc/orphans";
import { useT } from "../../i18n/hooks";
import { Button, Icon, Section, type IconName } from "../../ui";
import "./right.css";

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  frameId: NodeId;
};

/** Rows shown before the list is cut, so a rewrite that orphaned dozens stays readable. */
const MAX_ROWS = 8;

type Row = {
  key: string;
  ref: OrphanedRef;
  vid: string;
  kind: string;
  name: string;
  step: number | null;
};

const sameRows = (a: Row[], b: Row[]) => JSON.stringify(a) === JSON.stringify(b);

const KIND_ICONS: Record<string, IconName> = {
  comment: "comment",
  flow: "flow",
  "snapshot-action": "record",
};

function frameName(project: ProjectDocAccessor, boardId: BoardId, id: NodeId): string | null {
  const parsed = FrameNode.safeParse(project.boards.at(boardId)?.record("nodes")?.get(id));
  return parsed.success ? (parsed.data.name ?? null) : null;
}

/** What a reference is called in its row: the flow's target or the snapshot's name. */
function rowOf(project: ProjectDocAccessor, ref: OrphanedRef): Row {
  const row: Row = {
    key: orphanRefKey(ref),
    ref,
    vid: ref.vid,
    kind: ref.kind,
    name: "",
    step: null,
  };
  if (ref.kind === "flow") {
    const boardId = BoardId.safeParse(ref.boardId);
    const id = FlowId.safeParse(ref.id);
    if (!boardId.success || !id.success) return row;
    const to = readFlow(project, boardId.data, id.data)?.to;
    const name = to && "frameId" in to ? frameName(project, boardId.data, to.frameId) : null;
    return { ...row, name: name ?? "" };
  }
  if (ref.kind === "snapshot-action") {
    const id = SnapshotId.safeParse(ref.id);
    return {
      ...row,
      name: (id.success ? readSnapshot(project, id.data)?.name : undefined) ?? "",
      step: ref.actionIndex === undefined ? null : ref.actionIndex + 1,
    };
  }
  return row;
}

/** Changes of every place a registered provider reads references from. */
function useReferenceSources(project: ProjectDocAccessor): YObservable {
  return useMemo(() => {
    const stops = new Map<() => void, () => void>();
    return {
      observeDeep: (handler) => {
        stops.set(handler, orphanRegistry.subscribe(project, handler));
      },
      unobserveDeep: (handler) => {
        stops.get(handler)?.();
        stops.delete(handler);
      },
    };
  }, [project]);
}

/**
 * Health of a frame's page (04 · vid): references (flows, snapshot steps) that point at elements
 * this client's last edits removed from the page, read from the current document each time.
 * Dismissing a row only stops warning about that reference here; the document is not changed.
 */
export function OrphanWarnings({ project, boardId, frameId }: Props) {
  const t = useT("common");
  const node = project.boards.at(boardId)?.record("nodes")?.at(frameId)?.y ?? null;
  const pageId =
    useYValue(node, () => {
      const value = node?.get("pageId");
      return typeof value === "string" ? value : null;
    }) ?? null;
  const { lost: lostVids, dismissed } = usePageOrphans(pageId);
  const sources = useReferenceSources(project);
  const rows =
    useYValue(
      sources,
      () =>
        pageId === null || lostVids.size === 0
          ? []
          : findOrphanedRefs(pageId, lostVids, { project, registry: orphanRegistry })
              .filter((ref) => !dismissed.has(orphanRefKey(ref)))
              .map((ref) => rowOf(project, ref)),
      sameRows,
    ) ?? [];
  if (pageId === null || rows.length === 0) return null;

  const title = (row: Row) =>
    row.kind === "flow"
      ? t("orphans.flow")
      : row.kind === "snapshot-action"
        ? t("orphans.snapshotAction")
        : row.kind === "comment"
          ? t("canvas.tools.comment")
          : t("orphans.other");
  const detail = (row: Row) =>
    row.kind === "flow"
      ? row.name
        ? t("orphans.flowTo", { name: row.name })
        : t("orphans.flowDetail")
      : row.kind === "snapshot-action" && row.step !== null
        ? t("orphans.snapshotStep", { name: row.name, step: row.step })
        : null;
  const shown = rows.slice(0, MAX_ROWS);
  return (
    <Section
      title={
        <span className="fp-title">
          <Icon name="warning" size="sm" />
          {t("orphans.section")}
        </span>
      }
      aria-label={t("orphans.section")}
    >
      <ul className="ow-list" aria-label={t("orphans.list")}>
        {shown.map((row) => (
          <li key={row.key} className="ow-issue" data-kind={row.kind}>
            <Icon name={KIND_ICONS[row.kind] ?? "link"} />
            <div className="ow-issue__body">
              <b>{title(row)}</b>
              {detail(row) === null ? null : <div className="v-micro">{detail(row)}</div>}
              <div className="v-mono">{t("orphans.vid", { vid: row.vid })}</div>
            </div>
            <Button
              variant="ghost"
              size="sm"
              aria-label={t("orphans.dismissLabel", { title: title(row), vid: row.vid })}
              onClick={() => {
                dismissOrphanedRef(pageId, row.ref);
              }}
            >
              {t("orphans.dismiss")}
            </Button>
          </li>
        ))}
      </ul>
      {rows.length > shown.length ? (
        <p className="v-micro ow-more">
          {t("orphans.more", { count: rows.length - shown.length })}
        </p>
      ) : null}
    </Section>
  );
}
