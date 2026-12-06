import type { ActionOptions } from "../events";

/**
 * Scrolls instantly, whatever the page's `scroll-behavior`. Without a target the window scrolls;
 * with one, its own content does. `top`/`bottom` jump to an end vertically (and win over `y`),
 * `x`/`y` scroll to that position; an axis left out keeps its position. `to: "element"` brings
 * the target into view instead, aligned to the top, scrolling its ancestors and the window.
 */
export function scroll(
  doc: Document,
  { x, y, to }: ActionOptions<"scroll">,
  element?: Element | null,
): void {
  if (element === null) throw new Error("scroll: target not found");
  if (to === "element") {
    if (!element) throw new Error('scroll: to "element" needs a target');
    element.scrollIntoView({ block: "start", inline: "nearest", behavior: "instant" });
    return;
  }
  const box = element ?? doc.scrollingElement ?? doc.documentElement;
  const top = to === "top" ? 0 : to === "bottom" ? box.scrollHeight : (y ?? box.scrollTop);
  box.scrollTo({ left: x ?? box.scrollLeft, top, behavior: "instant" });
}
