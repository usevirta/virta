import {
  BoardId,
  CollectionId,
  Node,
  NodeId,
  FrameNode,
  SectionNode,
  GroupNode,
  StickyNode,
  TextNode,
  ShapeNode,
  ConnectorNode,
  FreehandNode,
  ImageNode,
  newId,
  transact,
  type ProjectDocAccessor,
} from "@virta/schema";
import { libraries, assets, type Db } from "@virta/schema/db";
import { ConflictError } from "@virta/schema/errors";
import {
  DUPLICATE_OFFSET,
  MAX_COORD,
  MAX_SIZE,
  adoptIntoSections,
  duplicateNodes,
  groupNodes,
  ungroupNodes,
  moveLayer,
  readZ,
  readZOrder,
  subtree,
  setFrameBreakpoint,
  setFrameClip,
  setFrameDataset,
  setFrameGridOverlay,
  setFrameHeight,
  setFrameModes,
  setFramePage,
  setFrameSnapshot,
  setFrameWidth,
  readBreakpointSettings,
  connectorGeometry,
  connectedCopy,
  attachableBox,
  createNode,
  deleteNodes,
  moveNode,
} from "@virta/schema/ops";
import { and, eq } from "drizzle-orm";
import { Text as SharedText } from "yjs";
import { z } from "zod";
import { validationError } from "../../errors";
import { found, jsonResult, MAX_NODE_TEXT, ProjectIdInput } from "../read/common";
import { libraryComponents, linkedLibraries } from "../read/libraries";
import { defineTool, type ToolRegistry } from "../registry";
import { changeProject, checkSize, invalid, writeHints } from "./common";
import type { AgentSession } from "../../session/agent-session";

const target = { projectId: ProjectIdInput, boardId: BoardId };
const nodeTarget = { ...target, nodeId: NodeId };
const omitGenerated = { id: true, z: true } as const;
const NewNode = z.discriminatedUnion("type", [
  FrameNode.omit(omitGenerated).strict(),
  SectionNode.omit(omitGenerated).strict(),
  GroupNode.omit(omitGenerated).strict(),
  StickyNode.omit(omitGenerated).strict(),
  TextNode.omit(omitGenerated).strict(),
  ShapeNode.omit(omitGenerated).strict(),
  ConnectorNode.omit(omitGenerated).strict(),
  FreehandNode.omit(omitGenerated).strict(),
  ImageNode.omit(omitGenerated).strict(),
]);
const fields = z.record(z.string(), z.unknown());
const coordinate = z.number().min(-MAX_COORD).max(MAX_COORD);
const layout = [
  "x",
  "y",
  "w",
  "h",
  "rotation",
  "parentId",
  "viewport",
  "points",
  "start",
  "end",
  "bend",
  "elbow",
  "labelPosition",
];

function validPoint({ x, y }: { x: number; y: number }) {
  return coordinate.safeParse(x).success && coordinate.safeParse(y).success;
}

function checkedNode(
  root: ProjectDocAccessor,
  boardId: BoardId,
  data: Record<string, unknown>,
  changes: Record<string, unknown>,
) {
  checkSize(changes);
  const schema = Node.options.find((option) => option.shape.type.value === data.type);
  if (
    !schema ||
    Object.keys(changes).some(
      (key) => !Object.hasOwn(schema.shape, key) || ["id", "z"].includes(key),
    )
  )
    throw invalid("Unknown node field");
  const parsed = Node.safeParse(data);
  if (!parsed.success) throw validationError(parsed.error);
  const node = parsed.data;
  if (
    node.w > MAX_SIZE ||
    node.h > MAX_SIZE ||
    !validPoint(node) ||
    ("text" in node && (node.text?.length ?? 0) > MAX_NODE_TEXT)
  )
    throw invalid("Node exceeds size limit");
  const nodes = found(root.boards.at(boardId)?.record("nodes"), "Board");
  const seen = new Set([node.id]);
  let parent = node.parentId;
  while (parent) {
    if (seen.has(parent)) throw invalid("Cyclic node parent");
    seen.add(parent);
    parent = found(nodes.get(parent), "Parent").parentId;
  }
  if (node.type === "frame") {
    const page = found(root.pages.get(node.pageId), "Page");
    if ("dataset" in changes && node.dataset && !Object.hasOwn(page.datasets, node.dataset))
      throw invalid("Unknown frame dataset");
    if (
      node.viewport.width > MAX_SIZE ||
      (node.viewport.height !== "auto" && node.viewport.height > MAX_SIZE)
    )
      throw invalid("Viewport too large");
    if (node.gridOverlay)
      found(root.tokens.record("gridStyles")?.at(node.gridOverlay), "Grid style");
    for (const [collectionId, modeId] of Object.entries(node.modes ?? {})) {
      const collection = found(
        root.tokens.record("collections")?.get(CollectionId.parse(collectionId)),
        "Collection",
      );
      found(
        collection.modes.find((mode) => mode.id === modeId),
        "Mode",
      );
    }
    if (
      node.snapshotId &&
      found(root.snapshots.get(node.snapshotId), "Snapshot").pageId !== node.pageId
    )
      throw invalid("Snapshot belongs to another page");
  }
  if (node.type === "section" && node.wireframe) {
    for (const collection of node.wireframe.tokenCollections ?? [])
      found(root.tokens.record("collections")?.at(collection), "Collection");
    for (const proposal of node.wireframe.proposals)
      for (const entry of proposal.pages) found(root.pages.get(entry.pageId), "Proposal page");
  }
  if (node.type === "connector") {
    for (const end of [node.start, node.end]) {
      if (!validPoint(end)) throw invalid("Connector endpoint exceeds coordinate limit");
      if (end.anchor && !end.nodeId) throw invalid("An anchor requires a connector target");
      if (end.nodeId) {
        found(nodes.at(end.nodeId), "Connector target");
        if (!attachableBox(nodes.y, end.nodeId)) throw invalid("Invalid connector target");
      }
    }
    if ((node.label?.length ?? 0) > MAX_NODE_TEXT) throw invalid("Connector label too long");
    if (node.start.nodeId && node.start.nodeId === node.end.nodeId)
      throw invalid("Connector ends must target different nodes");
    const geometry = connectorGeometry(nodes.y, node);
    if (
      !validPoint(geometry.start) ||
      !validPoint(geometry.end) ||
      geometry.w > MAX_SIZE ||
      geometry.h > MAX_SIZE
    )
      throw invalid("Connector exceeds size limit");
    return { ...node, ...geometry, label: node.label ?? "" };
  }
  if (node.type === "sticky" && node.annotates)
    found(nodes.at(node.annotates), "Annotation target");
  if (node.type === "shape") return { ...node, text: node.text ?? "" };
  return node;
}

export async function checkExternalRefs(
  db: Db,
  agent: AgentSession,
  node: Record<string, unknown>,
) {
  checkSize(node);
  if ("component" in node) {
    const ref = ShapeNode.shape.component.unwrap().strict().safeParse(node.component);
    if (!ref.success) throw validationError(ref.error);
    const [own] = await db
      .select({ id: libraries.id })
      .from(libraries)
      .where(
        and(
          eq(libraries.id, ref.data.libraryId),
          eq(libraries.workspaceId, agent.workspaceId),
          eq(libraries.projectId, agent.projectId),
        ),
      );
    const candidates = await libraryComponents(
      db,
      await agent.project(),
      agent.projectId,
      agent.workspaceId,
      own || ref.data.libraryId === agent.projectId ? "project" : ref.data.libraryId,
    );
    found(
      candidates.find((candidate) => candidate.component.id === ref.data.componentId),
      "Component",
    );
  }
  if ("wireframe" in node) {
    const meta = SectionNode.shape.wireframe.unwrap().safeParse(node.wireframe);
    if (!meta.success) throw validationError(meta.error);
    if (meta.data.libraries?.length) {
      const linked = await linkedLibraries(db, agent.projectId, agent.workspaceId);
      for (const id of meta.data.libraries)
        found(
          linked.find((link) => link.id === id),
          "Linked library",
        );
    }
  }
  if ("assetId" in node) {
    const id = z.uuid().safeParse(node.assetId);
    if (!id.success) throw validationError(id.error);
    const [asset] = await db
      .select({ id: assets.id })
      .from(assets)
      .where(
        and(
          eq(assets.id, id.data),
          eq(assets.projectId, agent.projectId),
          eq(assets.workspaceId, agent.workspaceId),
          eq(assets.status, "ready"),
        ),
      );
    found(asset, "Asset");
  }
}

export function updateBoardNode(
  root: ProjectDocAccessor,
  boardId: BoardId,
  id: NodeId,
  node: Record<string, unknown>,
) {
  const nodes = found(root.boards.at(boardId)?.record("nodes"), "Board");
  const before = found(nodes.get(id), "Node");
  if (
    ("type" in node && before.type !== node.type) ||
    "x" in node ||
    "y" in node ||
    "author" in node
  )
    throw invalid("Node type and author are fixed; use node.move for position");
  if (before.locked && ("breakpointId" in node || layout.some((key) => key in node)))
    throw new ConflictError("Node layout is locked");
  if (before.type === "connector" && ("w" in node || "h" in node))
    throw invalid("Set connector ends to resize it");
  let viewportPatch: Partial<FrameNode["viewport"]> | undefined;
  if (before.type === "frame") {
    const changes = { ...node };
    if ("breakpointId" in changes) {
      if ("viewport" in changes) throw invalid("Supply breakpointId or viewport");
      changes.viewport = { breakpointId: changes.breakpointId };
      delete changes.breakpointId;
    }
    if ("viewport" in changes) {
      const viewport = FrameNode.shape.viewport.partial().strict().safeParse(changes.viewport);
      if (!viewport.success) throw validationError(viewport.error);
      viewportPatch = viewport.data;
      const { width, height, breakpointId } = viewportPatch;
      if (width === undefined && height === undefined && breakpointId === undefined)
        throw invalid("Supply a viewport dimension or breakpoint");
      if (
        ("w" in changes && (width !== undefined || breakpointId !== undefined)) ||
        ("h" in changes && height !== undefined)
      )
        throw invalid("Supply frame dimensions only once");
      if (breakpointId !== undefined)
        found(
          readBreakpointSettings(root).breakpoints.find((b) => b.id === breakpointId),
          "Breakpoint",
        );
      changes.viewport = {
        width: width ?? before.viewport.width,
        height: height ?? before.viewport.height,
        breakpointId,
      };
    }
    if ("pageId" in changes && changes.pageId !== before.pageId) {
      changes.snapshotId ??= null;
    }
    if (changes.dataset === null) changes.dataset = undefined;
    node = changes;
  }
  const next = checkedNode(root, boardId, { ...before, ...node, id }, node);
  if (
    next.type === "frame" &&
    Math.min(
      next.w,
      next.h,
      next.viewport.width,
      next.viewport.height === "auto" ? 1 : next.viewport.height,
    ) < 1
  )
    throw invalid("Frame dimensions must be at least one pixel");
  const entry = found(nodes.at(id), "Node");
  const patch = Object.fromEntries(
    Object.entries(next).filter(
      ([key]) => Object.hasOwn(node, key) && key !== "text" && key !== "label",
    ),
  );
  const field = next.type === "connector" ? "label" : "text";
  const text = next.type === "connector" ? next.label : "text" in next ? next.text : undefined;
  transact(root.doc, "agent", () => {
    if (field in node && text !== undefined) {
      const shared: unknown = entry.y.get(field);
      if (!(shared instanceof SharedText)) throw new ConflictError("Node text is unavailable");
      if (shared.toJSON() !== text) {
        shared.delete(0, shared.length);
        shared.insert(0, text);
      }
    }
    if (next.type === "frame") {
      if ("pageId" in patch && before.type === "frame" && before.pageId !== next.pageId)
        setFramePage(root, boardId, id, next.pageId);
      if ("snapshotId" in patch) setFrameSnapshot(root, boardId, id, next.snapshotId);
      if ("dataset" in patch) setFrameDataset(root, boardId, id, next.dataset);
      if ("clip" in patch) setFrameClip(root, boardId, id, next.clip);
      if ("gridOverlay" in patch) setFrameGridOverlay(root, boardId, id, next.gridOverlay ?? null);
      if ("modes" in patch) setFrameModes(root, boardId, id, next.modes ?? {});
      if (viewportPatch?.breakpointId !== undefined)
        setFrameBreakpoint(root, boardId, id, viewportPatch.breakpointId);
      else if ("w" in patch || viewportPatch?.width !== undefined)
        setFrameWidth(root, boardId, id, "w" in patch ? next.w : next.viewport.width);
      if ("h" in patch || viewportPatch?.height !== undefined)
        setFrameHeight(root, boardId, id, "h" in patch ? next.h : next.viewport.height);
      for (const key of [
        "pageId",
        "snapshotId",
        "dataset",
        "clip",
        "gridOverlay",
        "modes",
        "viewport",
        "w",
        "h",
      ])
        delete patch[key];
    }
    if (next.type === "connector" && ("start" in patch || "end" in patch || "style" in patch)) {
      // Only write the supplied ends so concurrent edits to the other end survive.
      Object.assign(patch, { x: next.x, y: next.y, w: next.w, h: next.h });
    }
    entry.update(patch, "agent");
  });
}

const selection = { ...target, nodeIds: z.array(NodeId).min(1).max(500) };
const direction = z.enum(["front", "back", "forward", "backward"]);

export function reorderNode(
  root: ProjectDocAccessor,
  boardId: BoardId,
  nodeId: NodeId,
  to: z.infer<typeof direction>,
) {
  const nodes = found(root.boards.at(boardId)?.record("nodes"), "Board");
  const parent = found(nodes.at(nodeId), "Node").get("parentId");
  const siblings = readZOrder(root, boardId).filter(
    (id) => nodes.at(id)?.get("parentId") === parent,
  );
  const index = siblings.indexOf(nodeId);
  const above = to === "front" || to === "forward";
  const anchor =
    to === "front"
      ? siblings.at(-1)
      : to === "back"
        ? siblings[0]
        : siblings[index + (above ? 1 : -1)];
  if (anchor && anchor !== nodeId)
    moveLayer(root, boardId, nodeId, anchor, above ? "above" : "below");
  return { z: readZ(root, boardId, nodeId) };
}

export function registerNodeWrites(registry: ToolRegistry, { db }: { db: Db }) {
  registry.register(
    defineTool({
      name: "node.duplicate",
      title: "Duplicate nodes",
      description:
        "Copy selected subtrees. Return the new root ids. The default offset is 10 on each axis. Set connectSide on one shape or sticky for a connected copy with automatic spacing.",
      permission: "write",
      annotations: writeHints(false),
      input: z.strictObject({
        ...selection,
        connectSide: z.enum(["left", "right", "top", "bottom"]).optional(),
        offset: z.strictObject({ x: coordinate, y: coordinate }).optional(),
      }),
      handler: async (
        { projectId, boardId, nodeIds, connectSide, offset: requestedOffset },
        { session },
      ) =>
        jsonResult(
          await changeProject(db, await session(projectId), (root) => {
            const nodes = found(root.boards.at(boardId)?.record("nodes"), "Board");
            for (const id of nodeIds) found(nodes.at(id), "Node");
            if (connectSide) {
              if (nodeIds.length !== 1 || requestedOffset)
                throw invalid("Connected copy needs one shape or sticky and no offset");
              const result = connectedCopy(root, boardId, nodeIds[0]!, connectSide);
              if (!result) throw invalid("Cannot create connected copy");
              return { nodeIds: [result.copyId], connectorId: result.connectorId };
            }
            const offset = requestedOffset ?? DUPLICATE_OFFSET;
            for (const id of subtree(root, boardId, nodeIds)) {
              const node = found(nodes.get(id), "Node");
              const points = node.type === "connector" ? [node, node.start, node.end] : [node];
              for (const point of points) {
                if (!validPoint({ x: point.x + offset.x, y: point.y + offset.y }))
                  throw invalid("Duplicate exceeds coordinate limit");
              }
            }
            return { nodeIds: duplicateNodes(root, boardId, nodeIds, offset) };
          }),
        ),
    }),
  );
  registry.register(
    defineTool({
      name: "node.reorder",
      title: "Reorder a layer",
      description: "Move a layer with its descendants among siblings.",
      permission: "write",
      annotations: writeHints(false),
      input: z.strictObject({ ...nodeTarget, to: direction }),
      handler: async ({ projectId, boardId, nodeId, to }, { session }) =>
        jsonResult(
          await changeProject(db, await session(projectId), (root) =>
            reorderNode(root, boardId, nodeId, to),
          ),
        ),
    }),
  );
  registry.register(
    defineTool({
      name: "node.group",
      title: "Group or ungroup layers",
      description:
        "Group unlocked siblings, optionally in a section. Ungroup removes group containers and returns released children.",
      permission: "write",
      annotations: writeHints(true),
      input: z.strictObject({
        ...selection,
        action: z.enum(["group", "ungroup"]),
        sectionId: NodeId.optional(),
      }),
      handler: async ({ projectId, boardId, nodeIds, action, sectionId }, { session }) =>
        jsonResult(
          await changeProject(db, await session(projectId), (root) => {
            const nodes = found(root.boards.at(boardId)?.record("nodes"), "Board");
            const selected = [...new Set(nodeIds)];
            const parents = new Set(
              selected.map((id) => {
                const node = found(nodes.get(id), "Node");
                if (node.locked) throw new ConflictError("Node layout is locked");
                if (action === "ungroup" && node.type !== "group")
                  throw invalid("Select groups to ungroup");
                return node.parentId;
              }),
            );
            if (
              sectionId &&
              (found(nodes.get(sectionId), "Section").type !== "section" ||
                subtree(root, boardId, selected).has(sectionId))
            )
              throw invalid("Invalid target section");
            if (action === "group" && parents.size !== 1) throw invalid("Group siblings together");
            const groupId =
              action === "group" ? found(groupNodes(root, boardId, selected), "Group") : null;
            const members = groupId
              ? selected
              : ungroupNodes(root, boardId, selected).filter((id) => nodes.has(id));
            if (sectionId)
              adoptIntoSections(root, boardId, groupId ? [groupId] : members, sectionId);
            return { groupId, nodeIds: members };
          }),
        ),
    }),
  );
  registry.register(
    defineTool({
      name: "node.create",
      title: "Create a board node",
      description:
        "Create a typed board node at a position. The server assigns the id and stacking key. For connectors supply start/end {x,y,nodeId?,anchor?}. An anchor is a side or normalized local {x,y} projected to the outline. Omit nodeId and anchor for a free end.",
      permission: "write",
      annotations: writeHints(false),
      input: z.strictObject({ ...target, node: NewNode }),
      handler: async ({ projectId, boardId, node }, { session }) => {
        const agent = await session(projectId);
        if ("author" in node && node.author !== agent.actor.userId)
          throw invalid("Sticky author must be the current user");
        await checkExternalRefs(db, agent, node);
        return jsonResult(
          await changeProject(db, agent, (root) => {
            const id = newId<"NodeId">();
            createNode(root, boardId, checkedNode(root, boardId, { ...node, id }, node), "agent");
            return { nodeId: id };
          }),
        );
      },
    }),
  );
  registry.register(
    defineTool({
      name: "node.update",
      title: "Update a board node",
      description:
        "Patch node fields. Set breakpointId to bind a frame or w for custom width. Changing pageId resets the snapshot. Use node.move for position. Connector labelPosition is a path fraction (0 to 1). bend {x,y} and elbow {axis,offset} are relative to the endpoint midpoint in board units. Set either to null to restore automatic routing.",
      permission: "write",
      annotations: writeHints(true),
      input: z.strictObject({ ...nodeTarget, node: fields }),
      handler: async ({ projectId, boardId, nodeId, node }, { session }) => {
        const agent = await session(projectId);
        await checkExternalRefs(db, agent, node);
        return jsonResult(
          await changeProject(db, agent, (root) => {
            updateBoardNode(root, boardId, nodeId, node);
            return { nodeId };
          }),
        );
      },
    }),
  );
  registry.register(
    defineTool({
      name: "node.move",
      title: "Move a node",
      description: "Move a node and its descendants to an absolute board position.",
      permission: "write",
      annotations: writeHints(true),
      input: z.strictObject({ ...nodeTarget, x: coordinate, y: coordinate }),
      handler: async ({ projectId, boardId, nodeId, x, y }, { session }) =>
        jsonResult(
          await changeProject(db, await session(projectId), (root) => {
            found(root.boards.at(boardId)?.record("nodes")?.at(nodeId), "Node");
            if (!moveNode(root, boardId, nodeId, { x, y }, "agent"))
              throw new ConflictError("Node layout is locked");
            return { nodeId };
          }),
        ),
    }),
  );
  registry.register(
    defineTool({
      name: "node.delete",
      title: "Delete a node",
      description: "Delete a node, its descendants and attached flows and starting points.",
      permission: "write",
      annotations: writeHints(true),
      input: z.strictObject(nodeTarget),
      handler: async ({ projectId, boardId, nodeId }, { session }) =>
        jsonResult(
          await changeProject(db, await session(projectId), (root) => {
            found(root.boards.at(boardId)?.record("nodes")?.at(nodeId), "Node");
            if (!deleteNodes(root, boardId, [nodeId], "agent").length)
              throw new ConflictError("Node layout is locked");
            return { nodeId };
          }),
        ),
    }),
  );
}
