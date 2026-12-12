import * as Y from "yjs";
import {
  type Component,
  ComponentAttributeName,
  WireframeMeta,
  type BoardId,
  NodeId,
  ShapeNode,
  WireframeLayout,
} from "../doc";
import { readBoardNodes } from "../ops/board-nodes";
import { readBreakpointSettings } from "../ops/breakpoint-ops";
import { boundsOf } from "../ops/geometry";
import { adoptIntoSections } from "../ops/section-ops";
import { createShape } from "../ops/whiteboard-ops";
import { ObjectAccessor, toY, transact } from "./accessors";
import { readComponent } from "./component-ops";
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

/** Nearest section wins, including a default section nested inside a wireframe. */
export function wireframeSection(node: Y.Map<unknown>): NodeId | undefined {
  const nodes = node.parent;
  if (!(nodes instanceof Y.Map)) return;
  const seen = new Set<NodeId>();
  let id = NodeId.safeParse(node.get("parentId")).data;
  while (id && !seen.has(id)) {
    seen.add(id);
    const parent: unknown = nodes.get(id);
    if (!(parent instanceof Y.Map)) return;
    if (parent.get("type") === "section")
      return parent.get("role") === "wireframe" ? id : undefined;
    id = NodeId.safeParse(parent.get("parentId")).data;
  }
  return;
}

export function isWireframeContainer(node: Y.Map<unknown>): boolean {
  return (
    node.get("type") === "shape" &&
    ((node.has("layout") && WireframeLayout.safeParse(node.get("layout")).success) ||
      (node.has("screen") && !!ShapeNode.shape.screen.safeParse(node.get("screen")).data))
  );
}

/** Keep kind and columns atomic so concurrent writes cannot produce a non-grid with columns. */
export function setShapeLayout(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  patch: Pick<ShapeNode, "layout" | "repeat">,
): boolean {
  const nodes = project.boards.at(boardId)?.record("nodes");
  const node = nodes?.at(id)?.y;
  if (!nodes || node?.get("type") !== "shape" || !wireframeSection(node)) return false;
  const layout = ShapeNode.shape.layout.safeParse(patch.layout);
  const repeat = ShapeNode.shape.repeat.safeParse(patch.repeat);
  if (!layout.success || !repeat.success) return false;
  transact(project.doc, "user", () => {
    if ("repeat" in patch) {
      if (repeat.data === undefined) node.delete("repeat");
      else node.set("repeat", repeat.data);
    }
    if (!("layout" in patch)) return;
    if (layout.data) node.set("layout", layout.data);
    else {
      node.delete("layout");
      if (isWireframeContainer(node)) return;
      const parentId = NodeId.safeParse(node.get("parentId")).data;
      for (const childId of nodes.ids()) {
        const child = nodes.at(childId);
        if (child?.get("parentId") === id) child.update({ parentId }, "user");
      }
    }
  });
  return true;
}

export function annotationSection(target: Y.Map<unknown>): NodeId | undefined {
  if (target.get("type") !== "shape") return;
  if (
    !isWireframeContainer(target) &&
    !ShapeNode.shape.semantic.safeParse(target.get("semantic")).data &&
    !ShapeNode.shape.component.safeParse(target.get("component")).data
  )
    return;
  return wireframeSection(target);
}

/** Annotations are local to the board and section of their target. */
export function setAnnotation(
  project: ProjectDocAccessor,
  boardId: BoardId,
  stickyId: NodeId,
  targetId: NodeId | null,
): boolean {
  const nodes = project.boards.at(boardId)?.record("nodes");
  const sticky = nodes?.at(stickyId)?.y;
  if (sticky?.get("type") !== "sticky") return false;
  if (targetId === null) {
    if (!sticky.has("annotates")) return false;
    transact(project.doc, "user", () => sticky.delete("annotates"));
    return true;
  }
  const target = nodes?.at(targetId)?.y;
  const section = target && annotationSection(target);
  if (!section || (sticky.has("parentId") && wireframeSection(sticky) !== section)) return false;
  transact(project.doc, "user", () => {
    if (!sticky.has("parentId")) sticky.set("parentId", section);
    sticky.set("annotates", targetId);
  });
  return true;
}

export type BlockReference = NonNullable<ShapeNode["component"]>;

export function blockSemantic(node: Y.Map<unknown>) {
  return node.has("component") || node.has("screen")
    ? undefined
    : ShapeNode.shape.semantic.safeParse(node.get("semantic")).data;
}

export function resolveBlockComponent(
  project: ProjectDocAccessor,
  projectId: string,
  linked: readonly (Component & { libraryId?: string })[],
  ref: BlockReference,
) {
  const component =
    ref.libraryId === projectId
      ? readComponent(project, ref.componentId)
      : linked.find((item) => item.libraryId === ref.libraryId && item.id === ref.componentId);
  return component ? { component, missing: false as const } : { missing: true as const };
}

export function createComponentBlock(
  project: ProjectDocAccessor,
  boardId: BoardId,
  at: { x: number; y: number },
  reference: BlockReference,
) {
  const nodes = project.boards.at(boardId)?.record("nodes");
  const ref = ShapeNode.shape.component.safeParse(reference).data;
  if (!nodes || !ref || !Number.isFinite(at.x) || !Number.isFinite(at.y)) return;
  const section = readBoardNodes(project, boardId)
    .filter(({ box }) => box.type === "section")
    .map(({ id, box, locked }) => ({ id, area: boundsOf(box), locked }))
    .filter(
      ({ area }) =>
        at.x > area.x && at.y > area.y && at.x < area.x + area.w && at.y < area.y + area.h,
    )
    .sort((a, b) => a.area.w * a.area.h - b.area.w * b.area.h)[0];
  if (!section || section.locked || nodes.at(section.id)?.y.get("role") !== "wireframe") return;
  let id: NodeId | undefined;
  transact(project.doc, "user", () => {
    const shape = createShape(project, boardId, {
      shape: "rect",
      x: at.x - 100,
      y: at.y - 28,
      w: 200,
      h: 56,
    });
    id = shape.id;
    nodes.at(id)?.y.set("component", ref);
    adoptIntoSections(project, boardId, [id]);
  });
  return id;
}

export function setBlockAttribute(node: Y.Map<unknown>, name: string, value: string | null) {
  const ref = ShapeNode.shape.component.safeParse(node.get("component")).data;
  if (
    !node.doc ||
    !ref ||
    !wireframeSection(node) ||
    !ComponentAttributeName.safeParse(name).success
  )
    return false;
  const attrs = { ...ref.attrs };
  if (value === null) delete attrs[name];
  else attrs[name] = value;
  transact(node.doc, "user", () => node.set("component", { ...ref, attrs }));
  return true;
}
