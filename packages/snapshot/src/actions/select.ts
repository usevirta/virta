import { assertEditable, fireChange, fireInput, focusElement } from "../events";
import type { ActionOptions } from "../events";

/** Selects exactly the options with the given values, then fires input and change. */
export function select(element: Element, { values }: ActionOptions<"select">): void {
  if (!(element instanceof HTMLSelectElement))
    throw new Error(`select needs a <select>, got <${element.localName}>`);
  if (!element.multiple && values.length > 1)
    throw new Error("select got several values for a single-choice <select>");
  assertEditable(element, "select");
  const options = [...element.options];
  const missing = values.find((value) => !options.some((option) => option.value === value));
  if (missing !== undefined) throw new Error(`select has no option with value "${missing}"`);
  focusElement(element);
  for (const option of options) option.selected = values.includes(option.value);
  fireInput(element);
  fireChange(element);
}
