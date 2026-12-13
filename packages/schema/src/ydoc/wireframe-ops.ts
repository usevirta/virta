import * as Y from "yjs";
import {
  type Component,
  ComponentAttributeName,
  ConnectorNode,
  Page,
  PageId,
  FlowTrigger,
  Node,
  WireframeMeta,
  type BoardId,
  NodeId,
  ShapeNode,
  WireframeLayout,
} from "../doc";
import { ConflictError, ForbiddenError } from "../errors";
import { readBoardNodes } from "../ops/board-nodes";
import { readBreakpointSettings } from "../ops/breakpoint-ops";
import { boundsOf, readNodeBox } from "../ops/geometry";
import { duplicateNodes, removeSubtreesBypassingLocks, subtree } from "../ops/node-ops";
import { deletePage, type PageOpsContext } from "../ops/page-ops";
import { adoptIntoSections } from "../ops/section-ops";
import { createShape } from "../ops/whiteboard-ops";
import { can } from "../permissions";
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

type BriefPatch = Partial<Omit<WireframeMeta, "proposals" | "adoption">>;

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
    if (key === "proposals" || key === "adoption" || !Object.hasOwn(WireframeMeta.shape, key))
      return false;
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

function validBlockAttribute(component: Component, name: string, value: string | null) {
  if (!ComponentAttributeName.safeParse(name).success) return false;
  const axis = component.variants?.find((item) => item.name === name);
  if (axis) return value !== null && axis.values.includes(value);
  const prop = component.props.find((item) => item.name === name);
  if (!prop) return false;
  if (value === null) return true;
  if (prop.type === "boolean") return value === "";
  if (prop.type === "enum" && prop.options) return prop.options.includes(value);
  if (prop.type === "number")
    return (
      /^-?(?:[0-9]+|[0-9]*\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/.test(value) &&
      Number.isFinite(Number(value))
    );
  return true;
}

export function createComponentBlock(
  project: ProjectDocAccessor,
  boardId: BoardId,
  at: { x: number; y: number },
  reference: BlockReference,
  component: Component,
  expectedSection?: NodeId,
) {
  const nodes = project.boards.at(boardId)?.record("nodes");
  const ref = ShapeNode.shape.component.safeParse(reference).data;
  if (!nodes || !ref || !Number.isFinite(at.x) || !Number.isFinite(at.y)) return;
  if (
    ref.componentId !== component.id ||
    !Object.entries(ref.attrs ?? {}).every(([name, value]) =>
      validBlockAttribute(component, name, value),
    )
  )
    return;
  const section = readBoardNodes(project, boardId)
    .filter(({ box }) => box.type === "section")
    .map(({ id, box, locked }) => ({ id, area: boundsOf(box), locked }))
    .filter(
      ({ area }) =>
        at.x > area.x && at.y > area.y && at.x < area.x + area.w && at.y < area.y + area.h,
    )
    .sort((a, b) => a.area.w * a.area.h - b.area.w * b.area.h)[0];
  if (
    !section ||
    (expectedSection && section.id !== expectedSection) ||
    section.locked ||
    nodes.at(section.id)?.y.get("role") !== "wireframe"
  )
    return;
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

export function setBlockAttribute(
  node: Y.Map<unknown>,
  component: Component,
  name: string,
  value: string | null,
) {
  const ref = ShapeNode.shape.component.safeParse(node.get("component")).data;
  if (
    !node.doc ||
    !ref ||
    !wireframeSection(node) ||
    ref.componentId !== component.id ||
    !validBlockAttribute(component, name, value)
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

/** Metadata for the generated part of connector labels. Keep stored user text separate. */
export function connectorCaption(connector: Y.Map<unknown>) {
  const nodes = connector.parent;
  const proposalId = connector.get("proposalId");
  const sectionId =
    typeof proposalId === "string" &&
    ConnectorNode.shape.start.safeParse(connector.get("start")).data?.nodeId;
  const section: unknown = sectionId && nodes instanceof Y.Map && nodes.get(sectionId);
  const proposal =
    section instanceof Y.Map
      ? readWireframe(section)?.proposals.find((item) => item.id === proposalId)
      : undefined;
  return {
    proposal: proposal ? { label: proposal.label, status: proposal.status } : undefined,
    trigger: wireframeLink(connector)?.trigger,
  };
}

/** Exports and agent reads have no editor locale. */
export function connectorDisplayLabel(connector: Y.Map<unknown>, label = "") {
  const { proposal, trigger } = connectorCaption(connector);
  const triggers = {
    click: "On click",
    hover: "While hovering",
    press: "While pressing",
    submit: "On submit",
    keydown: "Key press",
    "after-delay": "After delay",
  };
  return [
    proposal ? `Proposal ${proposal.label}` : trigger && triggers[trigger],
    proposal?.status === "adopted" && "Adopted",
    label,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function setLinkTrigger(connector: Y.Map<unknown>, trigger: FlowTrigger) {
  if (!connector.doc || !wireframeLink(connector) || !FlowTrigger.safeParse(trigger).success)
    return false;
  transact(connector.doc, "user", () => connector.set("trigger", trigger));
  return true;
}

/** Capture all pages at risk, including screens outside the current comparison. */
export function proposalDeletionReview(
  project: ProjectDocAccessor,
  proposals: WireframeMeta["proposals"],
  chosenId: string,
) {
  const pages = proposals.flatMap((proposal) =>
    proposal.status === "active" && proposal.id !== chosenId
      ? proposal.pages.map(({ pageId }) => project.pages.get(pageId))
      : [],
  );
  return {
    revision: JSON.stringify(pages),
    sources: pages.flatMap((page) => (page ? [page.sourceDocId] : [])),
  };
}

/** Apply only the proposal set the designer reviewed. Yjs transactions cannot roll back. */
export function adoptWireframeProposal(
  { project, role }: Pick<PageOpsContext, "project" | "role">,
  boardId: BoardId,
  sectionId: NodeId,
  chosenId: string,
  reviewed: WireframeMeta["proposals"],
  others: "archive" | "delete" = "archive",
  reviewedRevision?: string,
): void {
  if (!can(role, "editProject")) throw new ForbiddenError();
  const nodes = project.boards.at(boardId)?.record("nodes");
  const section = nodes?.at(sectionId)?.y;
  const fields = section?.get("wireframe");
  const list: unknown = fields instanceof Y.Map && fields.get("proposals");
  const meta = section && readWireframe(section);
  const proposals = meta?.proposals;
  if (
    !nodes ||
    section?.get("type") !== "section" ||
    section.get("role") !== "wireframe" ||
    !(fields instanceof Y.Map) ||
    !(list instanceof Y.Array) ||
    !proposals ||
    JSON.stringify(proposals) !== JSON.stringify(reviewed) ||
    new Set(proposals.map((p) => p.id)).size !== proposals.length ||
    !proposals.some((p) => p.id === chosenId && p.status === "active")
  )
    throw new ConflictError("Proposal list changed");

  if (
    others === "delete" &&
    proposalDeletionReview(project, proposals, chosenId).revision !== reviewedRevision
  )
    throw new ConflictError("Proposal pages changed");

  const archive = new Set<string>();
  const discard = new Set<string>();
  const pages = new Set<PageId>();
  for (const proposal of proposals) {
    if (proposal.status === "archived") continue;
    if (proposal.id !== chosenId) {
      if (others === "delete" && proposal.status === "active") discard.add(proposal.id);
      else archive.add(proposal.id);
    }
    for (const { pageId, screenKey } of proposal.pages) {
      if (!project.pages.has(pageId) && proposal.id !== chosenId) continue;
      const page = Page.safeParse(project.pages.get(pageId)).data;
      if (
        page?.id !== pageId ||
        page.origin?.wireframeSectionId !== sectionId ||
        page.origin.proposalId !== proposal.id ||
        page.origin.screenKey !== screenKey
      )
        throw new ConflictError("Proposal page changed");
      if (archive.has(proposal.id)) pages.add(pageId);
    }
  }

  const remove = nodes.ids().filter((id) => {
    const node = nodes.at(id)?.y;
    if (node?.get("type") === "frame") {
      const pageId = PageId.safeParse(node.get("pageId")).data;
      return pageId && pages.has(pageId);
    }
    if (node?.get("type") !== "connector") return false;
    const proposalId = node.get("proposalId");
    return typeof proposalId === "string" && (archive.has(proposalId) || discard.has(proposalId));
  });
  transact(project.doc, "user", () => {
    removeSubtreesBypassingLocks(project, boardId, remove);
    for (const proposal of proposals) {
      if (discard.has(proposal.id))
        for (const { pageId } of proposal.pages) deletePage({ project, role }, pageId);
    }
    fields.set("adoption", {
      adoptedId: chosenId,
      archivedIds: proposals
        .filter((p) => p.id !== chosenId && !discard.has(p.id))
        .map((p) => p.id),
      deletedIds: [...(meta.adoption?.deletedIds ?? []), ...discard],
    } satisfies NonNullable<WireframeMeta["adoption"]>);
  });
}
