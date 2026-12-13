import { instanceMarkup } from "../../../editor/visual/insert-instance";
import type { Component } from "@virta/schema";

// Measure inside the sandbox. Transforms leave the intrinsic size unchanged, so late
// upgrades, fonts and panel resizes can all use the same observer without feedback.
const js = `
const item = document.querySelector(".pv-thumb");
const fit = new ResizeObserver(() => {
  const scale = Math.min(1,
    (innerWidth - 8) / Math.max(1, item.scrollWidth),
    (innerHeight - 8) / Math.max(1, item.scrollHeight));
  item.style.transform = "translate(-50%, -50%) scale(" + Math.max(0, scale) + ")";
});
fit.observe(item);
fit.observe(document.body);
`;

export function thumbnail(component: Component, scheme?: "light" | "dark") {
  return {
    html: `<div class="pv-thumb">${instanceMarkup(component, "preview")}</div>`,
    css: `${scheme ? `:root{color-scheme:${scheme}}` : ""}body{margin:0;height:100vh;overflow:hidden;background:${scheme ? "transparent" : "#f5f5f5"};color-scheme:${scheme ?? "light"}}
      .pv-thumb{position:absolute;left:50%;top:50%;display:grid;width:max-content}`,
    js,
  };
}
