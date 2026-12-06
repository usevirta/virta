import { firePointer, focusFromPointer, modifierFlags, movePointer } from "../events";
import type { ActionOptions } from "../events";

/**
 * Pointer click as a mouse user produces it: moves onto the element, then per click
 * pointerdown, mousedown (focus), pointerup, mouseup, click; `dblclick` after the second one.
 * The right button opens the context menu (after mousedown) and ends with `auxclick`.
 * A cancelled pointerdown suppresses the mouse events; focus moves only when both pointerdown
 * and mousedown went through. The click itself always fires.
 */
export function click(
  element: Element,
  { button = "left", modifiers, count = 1 }: ActionOptions<"click"> = {},
): void {
  const keys = modifierFlags(modifiers);
  const right = button === "right";
  const pressed = { ...keys, button: right ? 2 : 0, buttons: right ? 2 : 1 };
  const released = { ...pressed, buttons: 0 };
  movePointer(element, keys);
  for (let detail = 1; detail <= count; detail++) {
    const mouse = firePointer(element, "pointerdown", pressed);
    if (mouse && firePointer(element, "mousedown", { ...pressed, detail }))
      focusFromPointer(element);
    if (right) firePointer(element, "contextmenu", { ...pressed, detail });
    firePointer(element, "pointerup", released);
    if (mouse) firePointer(element, "mouseup", { ...released, detail });
    firePointer(element, right ? "auxclick" : "click", { ...released, detail });
  }
  if (!right && count === 2) firePointer(element, "dblclick", { ...released, detail: 2 });
}
