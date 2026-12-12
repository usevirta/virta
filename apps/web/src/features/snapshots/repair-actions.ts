import {
  isKnownAction,
  transact,
  type Action,
  type ProjectDocAccessor,
  type Snapshot,
  type SnapshotId,
  type TargetFallback,
  type Vid,
} from "@virta/schema";
import { readSnapshot } from "@virta/schema/ops";
import * as Y from "yjs";

type Target = { vid?: string; fallback?: TargetFallback };
export function repairTargets(action: Action): Target[] {
  if (!isKnownAction(action)) return [];
  if (action.t === "drag") return "dx" in action.to ? [action.from] : [action.from, action.to];
  if (action.t === "wait") return action.for ? [action.for.target] : [];
  return "target" in action && action.target ? [action.target] : [];
}
type Proposal = NonNullable<Snapshot["repair"]>[number];
export type Decision = Proposal & { targetIndex?: number; proposalIndex?: number };

type Entry = NonNullable<ReturnType<ProjectDocAccessor["snapshots"]["at"]>>;

/** Older peers can still append a plain action. Promote just that item on its first edit. */
function patchVid(entry: Entry, index: number, endpoint: number, vid: Vid) {
  const list = entry.objects("actions");
  const action = list?.get(index);
  if (!list || !action || !repairTargets(action)[endpoint]) return false;
  if (!list.at(index)) {
    list.delete(index, 1, "user");
    list.insert(index, [action], "user");
  }
  const map = list.at(index)?.y;
  const field = action.t === "drag" ? (endpoint === 0 ? "from" : "to") : "target";
  const owner = action.t === "wait" ? map?.get("for") : map;
  const target: unknown = owner instanceof Y.Map ? owner.get(field) : undefined;
  if (!(target instanceof Y.Map)) return false;
  target.set("vid", vid);
  return true;
}

/** Apply only proposals that still belong to the actions reviewed by the user. */
export function acceptRepairs(
  project: ProjectDocAccessor,
  snapshotId: SnapshotId,
  reviewed: Action[],
  decisions: Decision[],
) {
  const current = readSnapshot(project, snapshotId);
  if (
    !current ||
    !current.repair?.length ||
    JSON.stringify(current.actions) !== JSON.stringify(reviewed)
  )
    return;
  const proposals = current.repair;
  const entry = project.snapshots.at(snapshotId);
  if (!entry) return;
  transact(project.doc, "user", () => {
    const remaining = proposals.filter((proposal, index) => {
      const decision = decisions.find(
        (d) =>
          (d.proposalIndex === undefined || d.proposalIndex === index) &&
          d.actionIndex === proposal.actionIndex &&
          d.proposedVid === proposal.proposedVid,
      );
      const action = entry.objects("actions")?.get(proposal.actionIndex);
      if (!decision || !action) return true;
      const targets = repairTargets(action);
      const candidates = targets.filter(
        (t) => t.vid && t.fallback && t.vid !== proposal.proposedVid,
      );
      const target =
        decision.targetIndex === undefined
          ? candidates.length === 1
            ? candidates[0]
            : undefined
          : targets[decision.targetIndex];
      if (!target || !candidates.includes(target)) return true;
      return !patchVid(entry, proposal.actionIndex, targets.indexOf(target), proposal.proposedVid);
    });
    if (remaining.length === proposals.length) return;
    entry.set("repair", remaining.length ? remaining : undefined, "user");
  });
}

export function editBrokenStep(
  project: ProjectDocAccessor,
  id: SnapshotId,
  reviewed: Action[],
  index: number,
  replacement?: { targetIndex: number; vid: Vid },
) {
  const current = readSnapshot(project, id);
  if (
    !current ||
    JSON.stringify(current.actions) !== JSON.stringify(reviewed) ||
    !current.actions[index]
  )
    return;
  const entry = project.snapshots.at(id);
  if (!entry) return;
  transact(project.doc, "user", () => {
    if (replacement) {
      if (!patchVid(entry, index, replacement.targetIndex, replacement.vid)) return;
    } else entry.objects("actions")?.delete(index, 1, "user");
    const repair = current.repair
      ?.filter((p) => p.actionIndex !== index)
      .map((p) =>
        !replacement && p.actionIndex > index ? { ...p, actionIndex: p.actionIndex - 1 } : p,
      );
    entry.set("repair", repair?.length ? repair : undefined, "user");
  });
}
