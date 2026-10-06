import { transact } from "@virta/schema";
import type * as Y from "yjs";

/**
 * Auto height (03 · Frame): the frame takes the height of its rendered document. Every client
 * shows its own measurement right away; the node `h` in the document is written by one client only,
 * the one holding the page lock (it is editing the page, so its measurement is the fresh one).
 * Without a holder nobody writes and each client renders its local measurement. Writes skip
 * changes within `AUTO_HEIGHT_TOLERANCE` and wait `AUTO_HEIGHT_WRITE_DELAY_MS` for the content to
 * settle, so typing in the page does not stream geometry updates to every collaborator.
 */
export const AUTO_HEIGHT_TOLERANCE = 1;
export const AUTO_HEIGHT_WRITE_DELAY_MS = 250;

/** The height to store for a measurement, or null when the stored one is close enough. */
export function autoHeightToWrite(measured: number | null, stored: number): number | null {
  if (measured === null || !Number.isFinite(measured) || measured <= 0) return null;
  const next = Math.ceil(measured);
  return Math.abs(next - stored) > AUTO_HEIGHT_TOLERANCE ? next : null;
}

/** Writes the measured height into the node, outside the user's undo history. */
export function writeAutoHeight(node: Y.Map<unknown>, height: number): void {
  if (!node.doc) return;
  transact(node, "system", () => {
    node.set("h", height);
  });
}
