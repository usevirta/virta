import type { ActionOptions } from "../events";

/** Sets an attribute, or removes it when the value is null. Invalid names throw. */
export function setAttr(element: Element, { name, value }: ActionOptions<"setAttr">): void {
  if (value === null) element.removeAttribute(name);
  else element.setAttribute(name, value);
}
