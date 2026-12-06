import { Vid, type ProjectDocAccessor, type Snapshot, type SnapshotId } from "@virta/schema";
import type { SnapshotReplay } from "./frame-props";
import type { FrameSnapshotResult } from "./FrameHost";

/**
 * Repairs of a snapshot (05 · Target resolution): targets its replay found through a fallback on
 * an element with another vid are stored in `Snapshot.repair`, in the project document, so the
 * repair UI can offer them. Like auto height (`auto-height.ts`), they are written by one client
 * only, the one holding the page lock: its edits are what make vids go away, and it is allowed
 * to edit the project. Writing needs no lock of its own (the snapshot is board data).
 */

type Target = { vid: string; fallback?: unknown };

const isTarget = (value: unknown): value is Target =>
  typeof value === "object" && value !== null && "vid" in value && typeof value.vid === "string";

/** The targets of an action: `target`, `from` and `to` of a drag, `for.target` of a wait. */
function targetsOf(action: Snapshot["actions"][number]): Target[] {
  const fields = action as Record<string, unknown>;
  const waited = fields.for as { target?: unknown } | undefined;
  return [fields.target, fields.from, fields.to, waited?.target].filter(isTarget);
}

/** A proposal fits an action with a fallback target whose vid it would replace. */
const repairable = (action: Snapshot["actions"][number], vid: string) =>
  targetsOf(action).some((target) => target.fallback !== undefined && target.vid !== vid);

/**
 * The `repair` to store after a replay of the snapshot `snapshotId` (`undefined` clears it), or
 * null when nothing is to be written: the result belongs to another snapshot or to other actions
 * than the stored ones (they changed meanwhile), or the stored repairs are the same already.
 */
export function repairToWrite(
  result: FrameSnapshotResult,
  snapshotId: SnapshotId,
  stored: SnapshotReplay,
): { repair: Snapshot["repair"] } | null {
  if (result.snapshot.seed !== snapshotId) return null;
  if (JSON.stringify(result.snapshot.actions) !== JSON.stringify(stored.actions)) return null;
  // Frame messages are untrusted: only well-formed vids for targets the action has go in.
  const next = result.repairs.flatMap(({ actionIndex, proposedVid }) => {
    const vid = Vid.safeParse(proposedVid);
    const action = stored.actions[actionIndex];
    return vid.success && action && repairable(action, vid.data)
      ? [{ actionIndex, proposedVid: vid.data }]
      : [];
  });
  if (JSON.stringify(next) === JSON.stringify(stored.repair ?? [])) return null;
  return { repair: next.length > 0 ? next : undefined };
}

/** Writes the repairs of a snapshot, outside the user's undo history. */
export function writeSnapshotRepair(
  project: ProjectDocAccessor,
  snapshotId: SnapshotId,
  repair: Snapshot["repair"],
): void {
  project.snapshots.at(snapshotId)?.update({ repair }, "system");
}
