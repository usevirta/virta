import type { ActionOptions } from "../events";

/**
 * Removes the `remove` classes, then adds the `add` ones: a class in both ends up present.
 * Empty names and names with whitespace throw, as `classList` does.
 */
export function setClass(
  element: Element,
  { add = [], remove = [] }: ActionOptions<"setClass">,
): void {
  element.classList.remove(...remove);
  element.classList.add(...add);
}
