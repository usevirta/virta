import {
  transact,
  type Action,
  type Target,
  type BoardId,
  type NodeId,
  type PageId,
  type SnapshotId,
  type ProjectDocAccessor,
} from "@virta/schema";
import { createSnapshot, setFrameSnapshot } from "@virta/schema/ops";
export type Kind = "checked" | "open" | "hover" | "focus" | "value";
export function quickStates(
  tag: string,
  inputType: string,
  toggle: boolean,
  open: boolean,
): Kind[] {
  const kinds: Kind[] = ["hover", "focus"];
  if (tag === "input" && ["checkbox", "radio"].includes(inputType)) kinds.unshift("checked");
  else if (tag === "details" || tag === "summary" || toggle) {
    if (!open) kinds.unshift("open");
  } else if (
    tag === "textarea" ||
    (tag === "input" &&
      !["password", "file", "button", "submit", "reset", "image", "hidden"].includes(inputType))
  )
    kinds.unshift("value");
  return kinds;
}

export function quickAction(
  kind: Kind,
  target: Target,
  tag: string,
  implicitSummary: boolean,
  value: string,
): Action {
  const css = target.fallback?.css;
  const vid = "vid" in target ? target.vid : undefined;
  let action: Action;
  switch (kind) {
    case "checked":
      action = { t: "check", target, checked: true };
      break;
    case "open":
      if (tag === "details" && implicitSummary) {
        action = { t: "setAttr", target, name: "open", value: "" };
        break;
      }
      action = {
        t: "click",
        target:
          tag === "details"
            ? { fallback: { css: `${css ?? `[data-vid="${vid}"]`} > summary:first-of-type` } }
            : target,
      };
      break;
    case "value":
      action = { t: "setValue", target, value };
      break;
    default:
      action = { t: "forceState", target, states: [kind] };
  }

  return action;
}

export function saveQuickState(
  project: ProjectDocAccessor,
  boardId: BoardId,
  frameId: NodeId,
  pageId: PageId,
  snapshotId: SnapshotId | null,
  name: string,
  action: Action,
  seed?: SnapshotId,
) {
  transact(project.doc, "user", () => {
    if (snapshotId) {
      const entry = project.snapshots.at(snapshotId);
      const list = entry?.objects("actions");
      if (list) list.push([action], "user");
      else if (entry) entry.set("actions", [...entry.get("actions"), action], "user");
    } else {
      const snap = createSnapshot(project, { id: seed, pageId, name, actions: [action] });
      if (snap) setFrameSnapshot(project, boardId, frameId, snap.id);
    }
  });
}
