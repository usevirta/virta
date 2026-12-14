import { devices, expect, test } from "@playwright/test";
import { openRoom } from "./helpers/mcp-client";

// Keep the project's Chromium browser while emulating the phone's viewport and touch input.
const { defaultBrowserType, ...iphone } = devices["iPhone 15"];
void defaultBrowserType;
test.use({ ...iphone, locale: "en-US" });

test("a shared prototype fills the phone and keeps its flow when switching layouts", async ({
  playwright,
  page,
}) => {
  test.setTimeout(180_000);
  const room = await openRoom(playwright, "mobile", {});
  try {
    const mcp = room.admin.mcp;
    const name = `Mobile checkout ${room.run}`;
    const { projectId } = await mcp.call<{ projectId: string }>("project.create", { name });
    const { boards } = await mcp.call<{ boards: { id: string }[] }>("project.get", { projectId });
    const boardId = boards[0]!.id;
    const home = await mcp.call<{ pageId: string; frameId: string }>("page.create", {
      projectId,
      name: "Cart",
      frame: { boardId, x: 0, y: 0 },
      sources: { html: "<button>Checkout</button>", css: "button { padding: 20px }" },
    });
    const next = await mcp.call<{ frameId: string }>("page.create", {
      projectId,
      name: "Receipt",
      frame: { boardId, x: 1600, y: 0 },
      sources: { html: "<h1>Order received</h1>" },
    });
    const { html } = await mcp.call<{ html: string }>("page.get", {
      projectId,
      pageId: home.pageId,
    });
    const vid = /<button\b[^>]*data-vid="([0-9a-z]{8})"/.exec(html)?.[1];
    expect(vid).toBeDefined();
    await mcp.call("flow.create", {
      projectId,
      boardId,
      flow: {
        from: { frameId: home.frameId, vid },
        trigger: "click",
        to: { frameId: next.frameId },
      },
    });
    await mcp.call("startingPoint.update", {
      projectId,
      boardId,
      op: "create",
      frameId: home.frameId,
      name: "Checkout",
    });
    const { url } = await mcp.call<{ url: string }>("shareLink.create", {
      projectId,
      permission: "view",
      prototype: { boardId },
    });

    await page.goto("/s" + new URL(url).hash);
    const frame = page.locator("[data-current] iframe");
    const current = frame.contentFrame();
    await expect(frame).toHaveJSProperty("offsetWidth", 393, { timeout: 30_000 });
    await expect(page.locator('meta[name="apple-mobile-web-app-title"]')).toHaveAttribute(
      "content",
      name,
    );
    await current.getByRole("button", { name: "Checkout" }).tap();
    const receipt = current.getByRole("heading", { name: "Order received" });
    await expect(receipt).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: "Prototype controls" }).tap();
    await page.getByRole("radio", { name: "As designed · Desktop 1440" }).tap();
    await expect(frame).toHaveJSProperty("offsetWidth", 1440);
    await expect(receipt).toBeVisible();
  } finally {
    await room.close();
  }
});
