import { expect, it } from "vitest";
import { commands } from "vitest/browser";

declare module "vitest/browser" {
  interface BrowserCommands {
    serveExport(): Promise<void>;
  }
}

it("renders a page with only its exported modules, styles, assets and pinned imports", async () => {
  await commands.serveExport();
  const frame = document.createElement("iframe");
  frame.src = "/__export__/pages/home.html";
  try {
    await new Promise<void>((resolve) => {
      frame.onload = () => resolve();
      document.body.append(frame);
    });
    const doc = frame.contentDocument!;
    const card = doc.querySelector("shop-card")!;
    expect(doc.documentElement.dataset.imported).toBe("yes");
    expect(card.getAttribute("data-ready")).toBe("yes");
    expect(card.textContent).toBe("ShopSlot");
    expect(card.querySelector("lib-badge")?.shadowRoot?.textContent).toContain("Pinned");
    expect(card.querySelector("[data-vid],[data-virta-part]")).toBeNull();
    expect(card.querySelector("img")!.naturalWidth).toBeGreaterThan(0);
    await expect.poll(() => frame.contentWindow!.getComputedStyle(card).display).toBe("grid");
    card.setAttribute("label", "Changed");
    expect(card.textContent).toBe("ChangedSlot");
  } finally {
    frame.remove();
  }
});
