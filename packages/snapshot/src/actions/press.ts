import { focusElement, keyStroke } from "../events";
import type { ActionOptions } from "../events";

/**
 * Presses one key: keydown, keypress, keyup (with the text insertion for character keys in an
 * editable element). With a target, the target is focused first and receives the events;
 * without one (`undefined`) they go to the focused element. A target that did not resolve
 * (`null`) is an error, like for every other action.
 */
export function press(
  doc: Document,
  { key, modifiers }: ActionOptions<"press">,
  element?: Element | null,
): void {
  if (element === null) throw new Error("press: target not found");
  if (element) focusElement(element);
  const receiver = element ?? doc.activeElement ?? doc.body ?? doc.documentElement;
  keyStroke(receiver, key, modifiers);
}
