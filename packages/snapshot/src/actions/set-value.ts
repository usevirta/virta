import { assertEditable, fireChange, fireInput, focusElement, setNativeValue } from "../events";
import type { ActionOptions } from "../events";

/**
 * Sets the value of controls that are not typed into (range, color, date and the like) through
 * the native setter, then fires input and change. The browser sanitizes the value as usual.
 * Disabled and read-only controls are refused.
 */
export function setValue(element: Element, { value }: ActionOptions<"setValue">): void {
  assertEditable(element, "setValue");
  focusElement(element);
  setNativeValue(element, value);
  fireInput(element);
  fireChange(element);
}
