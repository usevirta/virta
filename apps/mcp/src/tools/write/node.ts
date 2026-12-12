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
import { MAX_COORD, MAX_SIZE, createNode, deleteNodes, moveNode } from "@virta/schema/ops";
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
const layout = ["x", "y", "w", "h", "rotation", "parentId", "viewport", "points", "start", "end"];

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
    ![node.x, node.y].every((n) => coordinate.safeParse(n).success) ||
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
    if (node.dataset && !Object.hasOwn(page.datasets, node.dataset))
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
  if (node.type === "connector")
    for (const end of [node.start, node.end])
      if (end.nodeId) found(nodes.at(end.nodeId), "Connector target");
  if (node.type === "sticky" && node.annotates)
    found(nodes.at(node.annotates), "Annotation target");
  if (node.type === "connector") return { ...node, label: node.label ?? "" };
  if (node.type === "shape") return { ...node, text: node.text ?? "" };
  return node;
}

async function checkExternalRefs(db: Db, agent: AgentSession, node: Record<string, unknown>) {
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
      own ? "project" : ref.data.libraryId,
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
  if (before.locked && layout.some((key) => key in node))
    throw new ConflictError("Node layout is locked");
  const next = checkedNode(root, boardId, { ...before, ...node, id }, node);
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
    entry.update(patch, "agent");
  });
}
export function registerNodeWrites(registry: ToolRegistry, { db }: { db: Db }) {
  registry.register(
    defineTool({
      name: "node.create",
      title: "Create a board node",
      description:
        "Create a typed board node at a position. The server assigns the id and stacking key.",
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
      description: "Patch fields of a board node. Use node.move to move its subtree.",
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
