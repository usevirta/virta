import { createContext } from "react";
import { useYValue } from "../../collab/useYValue";
import type { CameraStore } from "../../canvas/camera";
import type { SelectionStore } from "../../canvas/selection/selection-store";
import type { BoardId, ProjectDocAccessor, UserId, WorkshopBoard } from "@virta/schema";

export type Workshop = {
  project: ProjectDocAccessor;
  boardId: BoardId;
  board: WorkshopBoard;
  selection: SelectionStore;
  camera: CameraStore;
  editor: UserId | null;
  people: string[];
  offset: number;
};
export const WorkshopContext = createContext<Workshop | null>(null);
export const VOTING = "whiteboard.voting";
export const TIMER = "whiteboard.timer";
export function useVoting(board: WorkshopBoard) {
  const voting = useYValue(board.y, () => board.object("voting")?.y);
  return useYValue(
    voting ?? null,
    () => board.get("voting"),
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
  );
}
