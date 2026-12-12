import { BoardId } from "@virta/schema";
import { z } from "zod";
import { boardName, boardTop } from "../tools/read/board";
import { jsonContents, MAX_STRUCTURE_ITEMS } from "../tools/read/common";
import { defineResource, type ToolRegistry } from "../tools/registry";

/**
 * `virta://projects/{id}/boards/{boardId}`: a board with its nodes in stacking order. A large
 * board is cut after the first nodes (`truncated`); `board.get` pages through all of them.
 */
export function registerBoardResources(registry: ToolRegistry): void {
  registry.registerResource(
    defineResource({
      name: "board",
      uri: "virta://projects/{id}/boards/{boardId}",
      title: "Board",
      description:
        "A board's nodes with type, position, size and content, in stacking order (large boards: use board.get)",
      mimeType: "application/json",
      variables: z.strictObject({ id: z.uuid(), boardId: BoardId }),
      read: async (uri, { id, boardId }, { session }) => {
        const project = await (await session(id)).project();
        const top = boardTop(project, boardId, MAX_STRUCTURE_ITEMS);
        return jsonContents(uri, {
          id: boardId,
          name: boardName(project, boardId),
          nodeCount: top.total,
          flowCount: project.boards.at(boardId)?.record("flows")?.size ?? 0,
          nodes: top.nodes,
          truncated: top.truncated,
        });
      },
    }),
  );
}
