import { assertEditable, fireChange, fireInput, setNativeChecked } from "../events";
import { click } from "./click";
import type { ActionOptions } from "../events";

/**
 * Brings a checkbox or radio (or its label) to the wanted state with a click, so the page sees
 * click, input and change. A click the page cancels leaves the state as it is and is reported as
 * an error. Unchecking a radio, which no click can do, sets the state and fires input/change.
 * Custom controls are clicked when their `aria-checked` differs.
 */
export function check(element: Element, { checked }: ActionOptions<"check">): void {
  const input = element instanceof HTMLLabelElement ? element.control : element;
  if (input instanceof HTMLInputElement && (input.type === "checkbox" || input.type === "radio")) {
    assertEditable(input, "check");
    if (input.checked === checked) return;
    if (input.type === "radio" && !checked) {
      setNativeChecked(input, false);
      fireInput(input);
      fireChange(input);
      return;
    }
    click(element);
    if (input.checked !== checked) throw new Error("check: the page cancelled the click");
    return;
  }
  if (element.getAttribute("aria-checked") !== String(checked)) click(element);
}
