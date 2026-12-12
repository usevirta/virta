import { toDataUrl } from "./capture";
import type { SmartElement } from "./messages";

// Flatten vid-bearing descendants so nested elements never inherit their parent's FLIP twice.
// Copy paint and typography only. No handlers, markup, form values or page stylesheets cross.
const properties =
  "background-color background-image background-position background-size border-top border-right border-bottom border-left border-radius box-shadow color font-family font-size font-style font-weight line-height letter-spacing text-align text-decoration text-transform text-shadow white-space padding display align-items justify-content overflow object-fit".split(
    " ",
  );

export function collectSmart(win: Window): SmartElement[] {
  const result: SmartElement[] = [];
  let mediaBudget = 512000;
  const nodes = win.document.querySelectorAll("[data-vid]");
  if (nodes.length > 3000) return [];
  for (const element of nodes) {
    const vid = element.getAttribute("data-vid") ?? "";
    if (!/^[a-z0-9]{8}$/.test(vid)) continue;
    const { x, y, width, height } = element.getBoundingClientRect();
    if (
      width <= 0 ||
      height <= 0 ||
      x >= win.innerWidth ||
      y >= win.innerHeight ||
      x + width <= 0 ||
      y + height <= 0
    )
      continue;
    const style = win.getComputedStyle(element);
    if (style.visibility !== "visible") continue;
    if (result.length >= 400) return [];
    const css = properties.map((key) => key + ":" + style.getPropertyValue(key)).join(";");
    let text = "";
    for (const node of element.childNodes) {
      if (node.nodeType === 3) text += node.textContent ?? "";
      if (text.length > 4096) return [];
    }
    if (css.length > 4096) return [];
    let opacity = Number(style.opacity);
    for (let parent = element.parentElement; parent; parent = parent.parentElement)
      opacity *= Number(win.getComputedStyle(parent).opacity);
    const visual: SmartElement = { vid, x, y, width, height, opacity, css, text };
    if (
      element instanceof HTMLImageElement ||
      element instanceof HTMLVideoElement ||
      element instanceof HTMLCanvasElement
    ) {
      // Only already-readable pixels. Never repeat a page request in the viewer.
      const ratio = Math.min(1, 512 / Math.max(width, height));
      const image = toDataUrl(win.document, element, width * ratio, height * ratio);
      if (image && image.length <= 128000) {
        mediaBudget -= image.length;
        if (mediaBudget < 0) return [];
        visual.image = image;
      }
    }
    result.push(visual);
  }
  return result;
}
