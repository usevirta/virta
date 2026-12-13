import { defineComponents } from "@virta/components";
import { beforeAll, expect, it } from "vitest";
import recipes from "../../../../../packages/components/recipes/shadcn/recipes.json";
import type { CompileResult } from "./protocol";

let css: string;
beforeAll(async () => {
  const worker = new Worker(new URL("./tailwind.worker.ts", import.meta.url), { type: "module" });
  try {
    css = await new Promise<string>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<CompileResult>) => {
        if (data.css) resolve(data.css);
        else reject(new Error(data.error));
      };
      worker.onerror = (event) => reject(new Error(event.message));
      worker.postMessage({
        revision: 1,
        config: '@import "tailwindcss";',
        includeUtilities: false,
        sources: recipes.map((r) => r.source.template),
      });
    });
  } finally {
    worker.terminate();
  }
});

it.each(recipes)(
  "renders $component.tag with the stock Tailwind theme",
  async ({ component, source }) => {
    const tag = component.tag;
    expect(defineComponents([{ ...component, ...source, tag }]).defined).toEqual([tag]);
    // Tailwind registers custom properties at document scope.
    const surface = document.createElement("div");
    surface.style.cssText = "width:360px;padding:20px;background:white;font:16px/1.5 system-ui";
    const style = document.createElement("style");
    style.textContent = css + "\n*{animation:none!important}";
    const host = document.createElement(tag);
    surface.append(style, host);
    document.body.append(surface);
    try {
      await expect.poll(() => host.childElementCount).toBeGreaterThan(0);
      expect(host.shadowRoot).toBeNull();
      // Reference screenshots are recorded on macOS; fonts and rasterising differ on other systems.
      if (navigator.userAgent.includes("Macintosh")) {
        await expect.element(surface).toMatchScreenshot(tag + ".png");
      }
    } finally {
      surface.remove();
    }
  },
);
