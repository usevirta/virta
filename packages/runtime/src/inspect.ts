import {
  MAX_INSPECTED_ATTRIBUTES,
  MAX_INSPECTED_LENGTH,
  MAX_INSPECTED_PROPERTIES,
  MAX_TAG_LENGTH,
} from "./messages";
import { documentRect } from "./vid-rects";
import type { ElementInfo } from "./messages";

const cut = (value: string): string => value.slice(0, MAX_INSPECTED_LENGTH);

/**
 * What the visual editor shows of the element carrying `vid` (the first one in document order):
 * tag, attributes, text, the computed values of `properties`, its border box and its parent's
 * layout. Null when no element carries the vid. Reads only; never touches the page.
 */
export function getElementInfo(
  win: Window,
  vid: string,
  properties: readonly unknown[],
): ElementInfo | null {
  const element = win.document.querySelector(`[data-vid="${CSS.escape(vid)}"]`);
  if (!element) {
    return null;
  }
  const computed = win.getComputedStyle(element);
  const styles: Record<string, string> = {};
  for (const name of properties.slice(0, MAX_INSPECTED_PROPERTIES)) {
    if (typeof name === "string") {
      styles[cut(name)] = cut(computed.getPropertyValue(name));
    }
  }
  const parent = element.parentElement;
  const parentStyle = parent && win.getComputedStyle(parent);
  return {
    vid,
    tag: element.localName.slice(0, MAX_TAG_LENGTH),
    attributes: [...element.attributes]
      .slice(0, MAX_INSPECTED_ATTRIBUTES)
      .map((attribute) => ({ name: cut(attribute.name), value: cut(attribute.value) })),
    text: cut(element.textContent ?? ""),
    textOnly: element.childElementCount === 0,
    styles,
    rect: documentRect(win, element),
    parent: parentStyle && {
      tag: parent.localName.slice(0, MAX_TAG_LENGTH),
      display: parentStyle.display,
      flexDirection: parentStyle.flexDirection,
    },
  };
}
