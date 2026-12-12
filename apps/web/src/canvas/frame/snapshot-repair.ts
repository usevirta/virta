export { repairToWrite } from "@virta/snapshot/editing";
import type { ProjectDocAccessor, Snapshot, SnapshotId } from "@virta/schema";

/**
 * Repairs of a snapshot (05 · Target resolution): targets its replay found through a fallback on
 * an element with another vid are stored in `Snapshot.repair`, in the project document, so the
 * repair UI can offer them. Like auto height (`auto-height.ts`), they are written by one client
 * only, the one holding the page lock: its edits are what make vids go away, and it is allowed
 * to edit the project. Writing needs no lock of its own (the snapshot is board data).
 */
export function writeSnapshotRepair(
  project: ProjectDocAccessor,
  snapshotId: SnapshotId,
  repair: Snapshot["repair"],
): void {
  project.snapshots.at(snapshotId)?.update({ repair }, "system");
}
