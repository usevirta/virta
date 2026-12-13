import {
  Collection,
  Node,
  SectionNode,
  type BoardId,
  type Component,
  type Flow,
  type NodeId,
  type WireframeBlock,
  type WireframeLayout,
  type WireframeMeta,
} from "../doc";
import { NotFoundError, ValidationError } from "../errors";
import { readBreakpointSettings } from "../ops/breakpoint-ops";
import { connectorSummary } from "../ops/connector-routing";
import { readZOrder } from "../ops/z-order";
import { cssName } from "../token-names";
import { readComponents } from "../ydoc/component-ops";
import { wireframeLink } from "../ydoc/wireframe-ops";
import { templateKeys } from "./placeholders";
import type { ProjectDocAccessor } from "../ydoc/project-doc";

const MAX_WIREFRAME_DEPTH = 128;

export type WfNode = {
  id: NodeId;
  kind: "screen" | "container" | "block" | "text" | "image";
  x: number;
  y: number;
  w: number;
  h: number;
  semantic?: WireframeBlock;
  component?: { tag: string; attrs: Record<string, string>; missing?: true };
  layout?: WireframeLayout;
  repeat?: number;
  text?: string;
  placeholders?: string[];
  notes?: string[];
  children?: WfNode[];
};

export type WireframeReadModel = {
  section: { id: NodeId; name: string };
  brief: string;
  pageKind: WireframeMeta["pageKind"];
  dataset?: Record<string, unknown>;
  breakpoints: { id: string; name: string; width: number }[];
  screens: { key: string; sketches: { breakpointId: string; root: WfNode }[] }[];
  links: {
    connectorId: NodeId;
    geometry: ReturnType<typeof connectorSummary>;
    from: { screenKey: string; blockId: NodeId };
    toScreenKey: string;
    trigger: Flow["trigger"];
    label?: string;
  }[];
  notes: string[];
  tokens: { collection: string; cssNames: string[] }[];
  components: (Pick<Component, "tag" | "props" | "variants"> & { slots: string[] })[];
  proposals: WireframeMeta["proposals"];
};

type Context = {
  boardId?: BoardId;
  projectId?: string;
  projectLibraryId?: string;
  linked?: readonly (Component & { libraryId: string })[];
  collections?: Record<string, Collection>;
};

export function locateWireframe(project: ProjectDocAccessor, sectionId: NodeId, boardId?: BoardId) {
  for (const id of boardId ? [boardId] : project.boards.ids()) {
    const nodes = project.boards.at(id)?.record("nodes");
    if (!nodes?.at(sectionId)) continue;
    const section = SectionNode.safeParse(nodes.get(sectionId)).data;
    if (section?.id !== sectionId || section.role !== "wireframe" || !section.wireframe)
      throw new ValidationError([
        { path: ["sectionId"], code: "invalid", message: "Expected a wireframe section" },
      ]);
    return { boardId: id, nodes, section, meta: section.wireframe };
  }
  throw new NotFoundError("Section not found");
}

function ordered(children: WfNode[], layout?: WireframeLayout) {
  switch (layout?.kind) {
    case "row":
      return children.sort((a, b) => a.x - b.x);
    case "column":
      return children.sort((a, b) => a.y - b.y);
    case "grid":
      return children.sort((a, b) => a.y - b.y || a.x - b.x);
    default:
      return children;
  }
}

function tokenNames(project: ProjectDocAccessor, meta: WireframeMeta, context: Context) {
  const selected = meta.tokenCollections && new Set(meta.tokenCollections);
  const collections = context.collections ?? project.tokens.record("collections")?.toJSON() ?? {};
  return Object.values(collections).flatMap((value) => {
    const item = context.collections ? value : Collection.safeParse(value).data;
    if (!item || (selected && !selected.has(item.id))) return [];
    return [{ collection: item.name, cssNames: Object.values(item.variables).map(cssName) }];
  });
}

/** Index parent edges first so large unrelated nodes never need decoding. */
function sectionContents(
  project: ProjectDocAccessor,
  boardId: BoardId,
  sectionId: NodeId,
  nodes: ReturnType<typeof locateWireframe>["nodes"],
) {
  const edges = new Map<string, NodeId[]>();
  const connectors: NodeId[] = [];
  const order = readZOrder(project, boardId);
  for (const id of order) {
    const raw = nodes.at(id)?.y;
    if (raw?.get("type") === "connector") connectors.push(id);
    const parent = raw?.get("parentId");
    if (typeof parent !== "string") continue;
    const siblings = edges.get(parent) ?? [];
    siblings.push(id);
    edges.set(parent, siblings);
  }

  // Bypass groups before collecting siblings in global stacking order.
  const parents = new Map<NodeId, NodeId>([[sectionId, sectionId]]);
  const decoded = new Map<NodeId, Node>();
  for (const [parent, origin] of parents) {
    for (const id of edges.get(parent) ?? []) {
      const node = Node.safeParse(nodes.get(id)).data;
      if (!node || node.id !== id || node.type === "section") continue;
      if (node.type === "group") parents.set(id, origin);
      else {
        decoded.set(id, node);
        if (node.type === "shape") parents.set(id, id);
      }
    }
  }
  const members: Node[] = [];
  const children = new Map<NodeId, Node[]>();
  for (const id of order) {
    const node = decoded.get(id);
    const parent = node?.parentId && parents.get(node.parentId);
    if (!node || !parent) continue;
    members.push(node);
    const siblings = children.get(parent) ?? [];
    siblings.push(node);
    children.set(parent, siblings);
  }
  return { members, children, connectors };
}

/** Coordinates are stored in board space. Only emitted parents establish a new origin. */
export function buildWireframeReadModel(
  project: ProjectDocAccessor,
  sectionId: NodeId,
  context: Context = {},
): WireframeReadModel {
  const { boardId, nodes, section, meta } = locateWireframe(project, sectionId, context.boardId);
  const own = readComponents(project);
  const linked = context.linked ?? [];
  const preferred = new Set<string>(meta.libraries);
  const components = [...own, ...linked.filter((c) => preferred.has(c.libraryId))].map(
    ({ tag, props, slots, variants }) => ({
      tag,
      props,
      slots: slots.map((slot) => slot.name),
      ...(variants && { variants }),
    }),
  );
  const localTags = new Map(own.map((c) => [c.id, c.tag]));
  const linkedTags = new Map(linked.map((c) => [c.libraryId + "/" + c.id, c.tag]));
  const { members, children, connectors } = sectionContents(project, boardId, sectionId, nodes);
  const screens = new Map<string, WireframeReadModel["screens"][number]>();
  const emitted = new Map<NodeId, WfNode>();
  const screenIds = new Set<NodeId>();
  function addScreen(node: Node, key: string, breakpointId: string) {
    const screen = screens.get(key) ?? { key, sketches: [] };
    if (screen.sketches.some((s) => s.breakpointId === breakpointId))
      throw new ValidationError([
        { path: ["sectionId"], code: "duplicate", message: "Duplicate screen breakpoint" },
      ]);
    screenIds.add(node.id);
    screen.sketches.push({ breakpointId, root: build(node, section, 0) });
    screens.set(key, screen);
  }

  function build(node: Node, parent: Node, depth: number): WfNode {
    if (depth > MAX_WIREFRAME_DEPTH)
      throw new ValidationError([
        {
          path: ["sectionId"],
          code: "too_deep",
          message: `Wireframe nesting exceeds ${String(MAX_WIREFRAME_DEPTH)} levels`,
        },
      ]);
    const root = depth === 0;
    const shape = node.type === "shape" ? node : undefined;
    const result: WfNode = {
      id: node.id,
      kind: root
        ? "screen"
        : shape?.layout
          ? "container"
          : node.type === "text" || node.type === "image"
            ? node.type
            : "block",
      x: node.x - parent.x,
      y: node.y - parent.y,
      w: node.w,
      h: node.h,
    };
    emitted.set(node.id, result);
    if (shape?.layout) result.layout = shape.layout;
    if (shape?.repeat) result.repeat = shape.repeat;
    if (shape?.component && !root) {
      const { libraryId, componentId, attrs = {} } = shape.component;
      const tag =
        linkedTags.get(libraryId + "/" + componentId) ??
        (context.projectId === undefined ||
        libraryId === context.projectId ||
        libraryId === context.projectLibraryId
          ? localTags.get(componentId)
          : undefined);
      result.component = tag ? { tag, attrs } : { tag: "", attrs, missing: true };
    } else if (shape?.semantic && !root) result.semantic = shape.semantic;
    const text = node.type === "text" ? node.text : shape?.text;
    if (text !== undefined) {
      result.text = text;
      const keys = templateKeys(text);
      if (keys.length) result.placeholders = keys;
    }
    const nested = (children.get(node.id) ?? [])
      .filter(
        (child) =>
          child.type === "text" ||
          child.type === "image" ||
          (child.type === "shape" && !(child.shape === "rect" && child.screen)),
      )
      .map((child) => build(child, node, depth + 1));
    if (nested.length) result.children = ordered(nested, result.layout);
    return result;
  }

  for (const node of members) {
    if (node.type === "shape" && node.shape === "rect" && node.screen)
      addScreen(node, node.screen.key, node.screen.breakpointId);
  }
  if (!screens.size) addScreen(section, "main", meta.target.breakpointId);
  const notes: string[] = [];
  for (const node of members) {
    if (node.type !== "sticky") continue;
    const target = node.annotates && emitted.get(node.annotates);
    if (target) (target.notes ??= []).push(node.text);
    else notes.push(node.text);
  }
  const links: WireframeReadModel["links"] = [];
  for (const id of connectors) {
    const node = Node.safeParse(nodes.get(id)).data;
    if (node?.type !== "connector" || node.id !== id) continue;
    const blockId = node.start.nodeId;
    if (!blockId || !emitted.has(blockId) || !node.end.nodeId || !screenIds.has(node.end.nodeId))
      continue;
    const link = wireframeLink(nodes.at(node.id)!.y);
    if (link)
      links.push({
        connectorId: node.id,
        geometry: connectorSummary(nodes.y, nodes.at(node.id)!.y),
        from: { screenKey: link.from, blockId },
        toScreenKey: link.to,
        trigger: link.trigger,
        ...(node.label !== undefined && { label: node.label }),
      });
  }
  return {
    section: { id: sectionId, name: section.name ?? "" },
    brief: meta.brief,
    pageKind: meta.pageKind,
    ...(meta.dataset && { dataset: meta.dataset }),
    breakpoints: readBreakpointSettings(project).breakpoints.map(({ id, name, width }) => ({
      id,
      name,
      width,
    })),
    screens: [...screens.values()],
    links,
    notes,
    tokens: tokenNames(project, meta, context),
    components,
    proposals: meta.proposals,
  };
}
