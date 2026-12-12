import * as Y from "yjs";
import {
  type Component,
  ComponentAttributeName,
  ConnectorNode,
  FlowTrigger,
  Node,
  WireframeMeta,
  type BoardId,
  NodeId,
  ShapeNode,
  WireframeLayout,
} from "../doc";
import { readBoardNodes } from "../ops/board-nodes";
import { readBreakpointSettings } from "../ops/breakpoint-ops";
import { boundsOf, readNodeBox } from "../ops/geometry";
import { duplicateNodes, subtree } from "../ops/node-ops";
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

function releaseChildren(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  node: Y.Map<unknown>,
) {
  if (isWireframeContainer(node)) return;
  const nodes = project.boards.at(boardId)?.record("nodes");
  const parentId = NodeId.safeParse(node.get("parentId")).data;
  for (const childId of nodes?.ids() ?? []) {
    const child = nodes?.at(childId);
    if (child?.get("parentId") === id) child.update({ parentId }, "user");
  }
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
      releaseChildren(project, boardId, id, node);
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

export function readScreen(node: Y.Map<unknown> | undefined) {
  if (node?.get("type") !== "shape" || node.get("shape") !== "rect") return;
  return ShapeNode.shape.screen.safeParse(node.get("screen")).data;
}

export function sectionScreens(project: ProjectDocAccessor, boardId: BoardId, section: NodeId) {
  const nodes = project.boards.at(boardId)?.record("nodes");
  return (
    nodes?.ids().flatMap((id) => {
      const node = nodes.at(id)?.y;
      if (!node?.has("screen") || wireframeSection(node) !== section) return [];
      const screen = readScreen(node);
      return screen ? [{ id, ...screen }] : [];
    }) ?? []
  );
}

/** An ordinary copy or move into another section must not steal an existing screen key. */
export function disambiguateScreen(project: ProjectDocAccessor, boardId: BoardId, id: NodeId) {
  const node = project.boards.at(boardId)?.record("nodes")?.at(id)?.y;
  const screen = readScreen(node);
  if (!screen || !node) return;
  const section = wireframeSection(node);
  if (!section) return;
  const used = new Set(
    sectionScreens(project, boardId, section)
      .filter((item) => item.id !== id && item.breakpointId === screen.breakpointId)
      .map((item) => item.key),
  );
  if (!used.has(screen.key)) return;
  let n = 2;
  while (used.has(screen.key + "-" + n)) n++;
  transact(project.doc, "user", () => node.set("screen", { ...screen, key: screen.key + "-" + n }));
}

export function setWireframeScreen(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  input: { key: string; breakpointId?: string } | null,
) {
  const nodes = project.boards.at(boardId)?.record("nodes");
  const node = nodes?.at(id)?.y;
  const section = node && wireframeSection(node);
  if (
    !nodes ||
    !node ||
    !section ||
    node.get("type") !== "shape" ||
    node.get("shape") !== "rect" ||
    node.has("component")
  )
    return false;
  if (input === null) {
    if (!node.has("screen")) return false;
    transact(project.doc, "user", () => {
      node.delete("screen");
      releaseChildren(project, boardId, id, node);
    });
    return true;
  }
  const owner = nodes.at(section)?.y;
  const breakpointId = input.breakpointId ?? (owner && readWireframe(owner)?.target.breakpointId);
  const key = input.key.trim();
  if (
    !key ||
    !breakpointId ||
    !readBreakpointSettings(project).breakpoints.some((bp) => bp.id === breakpointId)
  )
    return false;
  if (
    sectionScreens(project, boardId, section).some(
      (other) => other.id !== id && other.key === key && other.breakpointId === breakpointId,
    )
  )
    return false;
  transact(project.doc, "user", () => node.set("screen", { key, breakpointId }));
  return true;
}

/** Keep all references and shared text independent using the board's normal duplication path. */
export function addScreenBreakpoint(
  project: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  breakpointId: string,
) {
  const nodes = project.boards.at(boardId)?.record("nodes");
  const root = ShapeNode.safeParse(nodes?.get(id)).data;
  const source = nodes?.at(id)?.y;
  const section = source && wireframeSection(source);
  const bp = readBreakpointSettings(project).breakpoints.find((item) => item.id === breakpointId);
  if (!nodes || !section || !root?.screen || root.shape !== "rect" || root.w <= 0 || !bp) return;
  const key = root.screen.key;
  const screens = sectionScreens(project, boardId, section);
  if (screens.some((screen) => screen.key === key && screen.breakpointId === bp.id)) return;
  for (const member of subtree(project, boardId, [id])) {
    const original = Node.safeParse(nodes.get(member)).data;
    if (!original) return;
  }
  const scale = bp.width / root.w;
  let left = root.x + root.w + 64;
  for (const screen of screens) {
    const sibling = ShapeNode.safeParse(nodes.get(screen.id)).data;
    if (sibling && sibling.y < root.y + root.h && sibling.y + sibling.h > root.y)
      left = Math.max(left, sibling.x + sibling.w + 64);
  }
  const scaleX = (x: number) => left + (x - left) * scale;
  let copy: NodeId | undefined;
  transact(project.doc, "user", () => {
    const [created] = duplicateNodes(project, boardId, [id], { x: left - root.x, y: 0 });
    if (!created) return;
    copy = created;
    for (const member of subtree(project, boardId, [created])) {
      const node = nodes.at(member)?.y;
      const data = Node.safeParse(nodes.get(member)).data;
      if (!node || !data) continue;
      node.set("x", scaleX(data.x));
      node.set("w", member === created ? bp.width : data.w * scale);
      if (member === created) node.set("screen", { key, breakpointId });
      if (data.type === "connector") {
        for (const end of ["start", "end"] as const)
          node.set(end, { ...data[end], x: scaleX(data[end].x) });
      }
    }
    const owner = nodes.at(section)?.y;
    const box = owner && readNodeBox(owner);
    if (owner && box && left + bp.width > box.x + box.w)
      owner.set("w", left + bp.width - box.x + 64);
  });
  return copy;
}

export function wireframeLink(connector: Y.Map<unknown>) {
  const nodes = connector.parent;
  if (connector.get("type") !== "connector" || !(nodes instanceof Y.Map)) return;
  const start = ConnectorNode.shape.start.safeParse(connector.get("start")).data?.nodeId;
  const end = ConnectorNode.shape.end.safeParse(connector.get("end")).data?.nodeId;
  const from: unknown = start && nodes.get(start);
  const to: unknown = end && nodes.get(end);
  if (
    !(from instanceof Y.Map) ||
    !(to instanceof Y.Map) ||
    from.get("type") !== "shape" ||
    readScreen(from)
  )
    return;
  if (!blockSemantic(from) && !ShapeNode.shape.component.safeParse(from.get("component")).data)
    return;
  const target = readScreen(to);
  const section = wireframeSection(from);
  if (!target || !section || wireframeSection(to) !== section) return;
  const seen = new Set<NodeId>();
  let parent = NodeId.safeParse(from.get("parentId")).data;
  while (parent && parent !== section && !seen.has(parent)) {
    seen.add(parent);
    const ancestor: unknown = nodes.get(parent);
    if (!(ancestor instanceof Y.Map)) return;
    const screen = readScreen(ancestor);
    if (screen) {
      if (screen.key === target.key) return;
      return {
        from: screen.key,
        to: target.key,
        trigger: FlowTrigger.safeParse(connector.get("trigger")).data ?? "click",
      };
    }
    parent = NodeId.safeParse(ancestor.get("parentId")).data;
  }
  return;
}

export function setLinkTrigger(connector: Y.Map<unknown>, trigger: FlowTrigger) {
  if (!connector.doc || !wireframeLink(connector) || !FlowTrigger.safeParse(trigger).success)
    return false;
  transact(connector.doc, "user", () => connector.set("trigger", trigger));
  return true;
}
