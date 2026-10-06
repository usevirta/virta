import { z } from "zod";
import type { BoardId, ProjectDocAccessor } from "@virta/schema";

export type BoardSummary = { id: BoardId; name: string; order: number };

/** Boards come from peers, so each one is validated before it reaches the UI. */
const BoardFields = z.object({ name: z.string(), order: z.number() });

/** Boards of the document in display order; entries with an invalid shape are skipped. */
export function readBoards(project: ProjectDocAccessor): BoardSummary[] {
  const boards: BoardSummary[] = [];
  for (const id of project.boards.ids()) {
    const board = project.boards.at(id);
    if (!board) continue;
    const fields = BoardFields.safeParse({ name: board.get("name"), order: board.get("order") });
    if (fields.success) boards.push({ id, ...fields.data });
  }
  return boards.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
}

export function sameBoards(a: readonly BoardSummary[], b: readonly BoardSummary[]): boolean {
  return (
    a.length === b.length &&
    a.every((board, index) => {
      const other = b[index];
      return (
        other !== undefined &&
        board.id === other.id &&
        board.name === other.name &&
        board.order === other.order
      );
    })
  );
}

/** Renames a board in one transaction attributed to the user; false when the board is gone. */
export function renameBoard(project: ProjectDocAccessor, id: BoardId, name: string): boolean {
  const board = project.boards.at(id);
  if (!board) return false;
  board.set("name", name, "user");
  return true;
}
