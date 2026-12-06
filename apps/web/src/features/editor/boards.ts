import type { BoardSummary } from "@virta/schema/ops";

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
