import * as Y from "yjs";
import { WireframeMeta, type BoardId, type NodeId } from "../doc";
import { readBreakpointSettings } from "../ops/breakpoint-ops";
import { ObjectAccessor, toY, transact } from "./accessors";
import { WireframeYShape } from "./project-shapes";
import type { ProjectDocAccessor } from "./project-doc";

/** A section keeps its brief and proposals dormant while its role is default. */
export function markWireframe(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  enabled: boolean,
): boolean {
  const node = project.boards.at(boardId)?.record("nodes")?.at(id)?.y;
  if (node?.get("type") !== "section") return false;
  const role = enabled ? "wireframe" : "default";
  const init = enabled && !node.has("wireframe");
  if (!init && node.get("role") === role) return false;
  transact(project.doc, "user", () => {
    if (init)
      node.set(
        "wireframe",
        toY(
          {
            target: { breakpointId: readBreakpointSettings(project).defaultBreakpointId },
            pageKind: "screen",
            brief: "",
            proposals: [],
          } satisfies WireframeMeta,
          WireframeYShape,
        ),
      );
    node.set("role", role);
  });
  return true;
}

type BriefPatch = Partial<Omit<WireframeMeta, "proposals">>;

export function wireframeDatasetFits(dataset: NonNullable<WireframeMeta["dataset"]>): boolean {
  return new TextEncoder().encode(JSON.stringify(dataset)).byteLength <= 64 * 1024;
}

/** Read the plain metadata even when displaying an older document. */
export function readWireframe(node: Y.Map<unknown>): WireframeMeta | undefined {
  const raw = node.get("wireframe");
  return WireframeMeta.safeParse(raw instanceof Y.Map ? raw.toJSON() : raw).data;
}

export function updateWireframe(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  patch: BriefPatch,
): boolean {
  const node = project.boards.at(boardId)?.record("nodes")?.at(id)?.y;
  if (node?.get("type") !== "section" || node.get("role") !== "wireframe") return false;
  const current = node.get("wireframe");
  if (!(current instanceof Y.Map) || !(current.get("proposals") instanceof Y.Array)) return false;
  for (const [key, value] of Object.entries(patch)) {
    if (key === "proposals" || !Object.hasOwn(WireframeMeta.shape, key)) return false;
    if (!WireframeMeta.shape[key as keyof BriefPatch].safeParse(value).success) return false;
  }
  if (patch.dataset && !wireframeDatasetFits(patch.dataset)) return false;
  const fields = new ObjectAccessor<WireframeMeta, typeof WireframeYShape>(
    current,
    WireframeYShape,
  );
  fields.update(patch, "user");
  return true;
}
