import {
  PageId,
  SnapshotId,
  type BoardId,
  type NodeId,
  type ProjectDocAccessor,
} from "@virta/schema";
import {
  createSnapshot,
  moveSnapshot,
  readPageSnapshots,
  renameSnapshot,
  setFrameSnapshot,
  type PageSnapshot,
} from "@virta/schema/ops";
import { useId, useState } from "react";
import { useYValue } from "../../collab/useYValue";
import { DeleteSnapshotDialog } from "../../features/snapshots/DeleteSnapshotDialog";
import { useT } from "../../i18n/hooks";
import {
  Button,
  HStack,
  Icon,
  Input,
  List,
  Prop,
  Row,
  RowEnd,
  RowHover,
  RowLabel,
  RowMeta,
  Section,
  Select,
} from "../../ui";
import { useLeftPanel } from "../left/left-context";
import "./FrameSnapshot.css";

type Props = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  frameId: NodeId;
  /** Viewers see the snapshot but cannot change it. */
  readOnly?: boolean;
};

const DEFAULT = "";

const sameJson = <T,>(a: T, b: T) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** The frame's page and the snapshot it selects (the id as stored, possibly dangling). */
function useFrameSnapshots(project: ProjectDocAccessor, boardId: BoardId, frameId: NodeId) {
  const node = project.boards.at(boardId)?.record("nodes")?.at(frameId)?.y ?? null;
  const frame = useYValue(
    node,
    () => {
      const pageId = PageId.safeParse(node?.get("pageId"));
      const snapshotId = SnapshotId.safeParse(node?.get("snapshotId"));
      return {
        pageId: pageId.success ? pageId.data : null,
        snapshotId: snapshotId.success ? snapshotId.data : null,
      };
    },
    sameJson,
  );
  const pageId = frame?.pageId ?? null;
  const snapshots =
    useYValue(
      project.snapshots.y,
      () => (pageId === null ? [] : readPageSnapshots(project, pageId)),
      sameJson,
    ) ?? [];
  // A snapshot that is gone, or of another page, shows (and is listed as) the default state.
  const shown = snapshots.find((snapshot) => snapshot.id === frame?.snapshotId)?.id ?? null;
  return { pageId, snapshots, shown };
}

/**
 * The Snapshot row of the Frame section (03 · Frame, mock editor.js "Snapshot"): which state of its
 * page the frame shows, a snapshot or the default state, and a button creating a snapshot of the
 * page that the frame then shows.
 */
export function FrameSnapshotProp({ project, boardId, frameId, readOnly = false }: Props) {
  const t = useT("common");
  const id = useId();
  const panel = useLeftPanel();
  const { pageId, snapshots, shown } = useFrameSnapshots(project, boardId, frameId);
  if (pageId === null) return null;
  const create = () => {
    const names = new Set(snapshots.map((snapshot) => snapshot.name));
    let n = snapshots.length + 1;
    while (names.has(t("snapshots.newName", { n }))) n += 1;
    const created = createSnapshot(project, { pageId, name: t("snapshots.newName", { n }) });
    if (created) setFrameSnapshot(project, boardId, frameId, created.id);
  };
  return (
    <Prop label={t("snapshots.snapshot")} htmlFor={`${id}-snapshot`}>
      <HStack className="fs-prop">
        <Select
          id={`${id}-snapshot`}
          size="sm"
          value={shown ?? DEFAULT}
          disabled={readOnly}
          onChange={(event) => {
            const value = event.target.value;
            setFrameSnapshot(
              project,
              boardId,
              frameId,
              value === DEFAULT ? null : (value as SnapshotId),
            );
          }}
        >
          <option value={DEFAULT}>{t("snapshots.default")}</option>
          {snapshots.map((snapshot) => (
            <option key={snapshot.id} value={snapshot.id}>
              {snapshot.actions.length > 0
                ? t("snapshots.option", {
                    name: snapshot.name,
                    steps: t("snapshots.steps", { count: snapshot.actions.length }),
                  })
                : snapshot.name}
            </option>
          ))}
        </Select>
        {!readOnly && panel?.recordFrame && (
          <Button
            size="sm"
            icon
            aria-label={t("recorder.record")}
            tip={t("recorder.record")}
            onClick={() => panel.recordFrame?.(frameId)}
          >
            <Icon name="record" />
          </Button>
        )}
        {readOnly ? null : (
          <Button
            size="sm"
            icon
            aria-label={t("snapshots.new")}
            tip={t("snapshots.new")}
            onClick={create}
          >
            <Icon name="plus" />
          </Button>
        )}
      </HStack>
    </Prop>
  );
}

/**
 * Snapshots section of a selected frame: the snapshots of its page, the one it shows marked, to
 * show (click), rename, reorder and delete (with the choice for the frames showing it). Nothing
 * when the page has none: they are created from the Snapshot row of the Frame section.
 */
export function FrameSnapshot({ project, boardId, frameId, readOnly = false }: Props) {
  const t = useT("common");
  const { pageId, snapshots, shown } = useFrameSnapshots(project, boardId, frameId);
  const [renaming, setRenaming] = useState<{ id: SnapshotId; name: string } | null>(null);
  const [deleting, setDeleting] = useState<SnapshotId | null>(null);
  if (pageId === null || (snapshots.length === 0 && deleting === null)) return null;

  const steps = (snapshot: PageSnapshot) =>
    snapshot.actions.length > 0
      ? t("snapshots.steps", { count: snapshot.actions.length })
      : t("snapshots.empty");
  const select = (snapshotId: SnapshotId | null) => {
    if (!readOnly) setFrameSnapshot(project, boardId, frameId, snapshotId);
  };
  const commitRename = () => {
    if (renaming) renameSnapshot(project, renaming.id, renaming.name);
    setRenaming(null);
  };

  return (
    <Section
      title={
        <span className="fp-title">
          <Icon name="layers" size="sm" />
          {t("snapshots.section")}
        </span>
      }
      aria-label={t("snapshots.section")}
    >
      {snapshots.length > 0 ? (
        <List className="fs-list" aria-label={t("snapshots.list")}>
          {snapshots.map((snapshot, index) =>
            renaming?.id === snapshot.id ? (
              <form
                key={snapshot.id}
                className="fs-rename"
                onSubmit={(event) => {
                  event.preventDefault();
                  commitRename();
                }}
              >
                <Input
                  size="sm"
                  autoFocus
                  aria-label={t("snapshots.name")}
                  value={renaming.name}
                  onChange={(event) => {
                    setRenaming({ id: snapshot.id, name: event.target.value });
                  }}
                  onBlur={commitRename}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.stopPropagation();
                      setRenaming(null);
                    }
                  }}
                />
              </form>
            ) : (
              <Row
                key={snapshot.id}
                active={snapshot.id === shown}
                className="fs-row"
                aria-current={snapshot.id === shown ? "true" : undefined}
                onClick={() => {
                  select(snapshot.id);
                }}
                onDoubleClick={() => {
                  if (!readOnly) setRenaming({ id: snapshot.id, name: snapshot.name });
                }}
              >
                <span
                  className={snapshot.actions.length > 0 ? "fs-dot fs-dot--steps" : "fs-dot"}
                  aria-hidden="true"
                />
                <RowLabel>{snapshot.name}</RowLabel>
                <RowEnd>
                  {readOnly ? null : (
                    <RowHover>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon
                        aria-label={t("snapshots.moveUp", { name: snapshot.name })}
                        disabled={index === 0}
                        onClick={(event) => {
                          event.stopPropagation();
                          moveSnapshot(project, snapshot.id, index - 1);
                        }}
                      >
                        <Icon name="arrowUp" size="sm" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon
                        aria-label={t("snapshots.moveDown", { name: snapshot.name })}
                        disabled={index === snapshots.length - 1}
                        onClick={(event) => {
                          event.stopPropagation();
                          moveSnapshot(project, snapshot.id, index + 1);
                        }}
                      >
                        <Icon name="arrowDown" size="sm" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon
                        aria-label={t("snapshots.rename", { name: snapshot.name })}
                        onClick={(event) => {
                          event.stopPropagation();
                          setRenaming({ id: snapshot.id, name: snapshot.name });
                        }}
                      >
                        <Icon name="type" size="sm" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        icon
                        aria-label={t("snapshots.delete", { name: snapshot.name })}
                        onClick={(event) => {
                          event.stopPropagation();
                          setDeleting(snapshot.id);
                        }}
                      >
                        <Icon name="trash" size="sm" />
                      </Button>
                    </RowHover>
                  )}
                  <RowMeta>{steps(snapshot)}</RowMeta>
                </RowEnd>
              </Row>
            ),
          )}
        </List>
      ) : null}
      {deleting === null ? null : (
        <DeleteSnapshotDialog
          project={project}
          snapshotId={deleting}
          onClose={() => {
            setDeleting(null);
          }}
        />
      )}
    </Section>
  );
}
