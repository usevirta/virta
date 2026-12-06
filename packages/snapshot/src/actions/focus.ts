import { focusElement } from "../events";

/** Focuses the element; the browser fires focus/focusin and blur/focusout on the previous one. */
export function focus(element: Element): void {
  focusElement(element);
}

export function blur(element: Element): void {
  if (element instanceof HTMLElement || element instanceof SVGElement) element.blur();
}
