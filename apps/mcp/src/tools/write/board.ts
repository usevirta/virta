import { BoardId, type ProjectDocAccessor } from "@virta/schema";
import { ConflictError, DomainError } from "@virta/schema/errors";
import {
  createBoard,
  deleteBoard,
  MAX_NAME_LENGTH,
  nodeDeletionImpact,
  readBoards,
  renameBoard,
  reorderBoard,
} from "@virta/schema/ops";
import { z } from "zod";
import { found, jsonResult, ProjectIdInput } from "../read/common";
import { defineTool, type ToolRegistry } from "../registry";
import { changeProject, writeHints } from "./common";
import type { Db } from "@virta/schema/db";

const name = z.string().trim().min(1).max(MAX_NAME_LENGTH).optional();
const target = { projectId: ProjectIdInput, boardId: BoardId };

export function removeBoard(root: ProjectDocAccessor, boardId: BoardId, force: boolean) {
  found(root.boards.at(boardId), "Board");
  if (readBoards(root).length <= 1) throw new ConflictError("Cannot delete the last board");
  const orphans = nodeDeletionImpact(root, boardId, "board");
  const { nodes } = orphans;
  if (!force && (nodes.length || orphans.flows.length || orphans.startingPoints.length))
    throw new DomainError("orphaned_refs", "Deleting this board removes its contents", {
      orphans,
      refs: [
        ...nodes,
        ...orphans.flows.map((f) => f.id),
        ...orphans.startingPoints.map((s) => s.id),
      ],
    });
  return { deleted: deleteBoard(root, boardId), orphans };
}

export function registerBoardWrites(registry: ToolRegistry, { db }: { db: Db }) {
  registry.register(
    defineTool({
      name: "board.create",
      title: "Create a board",
      description: "Append a board with an optional name.",
      permission: "write",
      annotations: writeHints(false),
      input: z.strictObject({ projectId: ProjectIdInput, name }),
      handler: async ({ projectId, name }, { session }) =>
        jsonResult(
          await changeProject(db, await session(projectId), (root) => ({
            boardId: createBoard(root, name),
          })),
        ),
    }),
  );
  registry.register(
    defineTool({
      name: "board.update",
      title: "Update a board",
      description: "Rename a board or move it to a zero-based position.",
      permission: "write",
      annotations: writeHints(false),
      input: z.strictObject({ ...target, name, position: z.int().nonnegative().optional() }),
      handler: async ({ projectId, boardId, name, position }, { session }) =>
        jsonResult(
          await changeProject(db, await session(projectId), (root) => {
            found(root.boards.at(boardId), "Board");
            if (name) renameBoard(root, boardId, name);
            if (position !== undefined) reorderBoard(root, boardId, position);
            return { boardId };
          }),
        ),
    }),
  );
  registry.register(
    defineTool({
      name: "board.delete",
      title: "Delete a board",
      description:
        "Delete a board. Nonempty boards require force=true after reviewing the affected nodes, flows and starting points.",
      permission: "write",
      annotations: writeHints(true),
      input: z.strictObject({ ...target, force: z.boolean().default(false) }),
      handler: async ({ projectId, boardId, force }, { session }) =>
        jsonResult(
          await changeProject(db, await session(projectId), (root) =>
            removeBoard(root, boardId, force),
          ),
        ),
    }),
  );
}
