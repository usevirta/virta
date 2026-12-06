import { movePointer } from "../events";

/** Moves the virtual pointer onto the element (over/enter/move, out/leave on the previous one). */
export function hover(element: Element): void {
  movePointer(element);
}
