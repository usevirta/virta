import { devices, expect, test, type Locator } from "@playwright/test";
import { openRoom } from "./helpers/mcp-client";

const { defaultBrowserType, ...iphone } = devices["iPhone 15"];
void defaultBrowserType;
test.use({ locale: "en-US", viewport: { width: 1440, height: 900 } });

/** Screen coordinates for real touch input on the inert board layer. */
async function center(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("Missing canvas or frame");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test("pinch a board, play a frame and return to the last screen on that board", async ({
  playwright,
  browser,
  page: desktop,
}) => {
  test.setTimeout(180_000);
  const room = await openRoom(playwright, "browse", {});
  try {
    const { mcp, http } = room.admin;
    const name = `Shop ${room.run}`;
    const { projectId } = await mcp.call<{ projectId: string }>("project.create", { name });
    const { boardId } = await mcp.call<{ boardId: string }>("board.create", {
      projectId,
      name: "Checkout",
    });
    const cart = await mcp.call<{ pageId: string; frameId: string }>("page.create", {
      projectId,
      name: "Cart",
      frame: { boardId, x: 0, y: 0 },
      sources: { html: "<button>Pay</button>", css: "button { padding: 20px }" },
    });
    const receipt = await mcp.call<{ frameId: string }>("page.create", {
      projectId,
      name: "Receipt",
      frame: { boardId, x: 0, y: 1300 },
      sources: { html: "<h1>Paid</h1>" },
    });
    const { html } = await mcp.call<{ html: string }>("page.get", {
      projectId,
      pageId: cart.pageId,
    });
    const vid = /<button\b[^>]*data-vid="([0-9a-z]{8})"/.exec(html)?.[1];
    expect(vid).toBeDefined();
    await mcp.call("flow.create", {
      projectId,
      boardId,
      flow: {
        from: { frameId: cart.frameId, vid },
        trigger: "click",
        to: { frameId: receipt.frameId },
      },
    });

    await desktop.context().addCookies((await http.storageState()).cookies);
    await desktop.goto("/");
    await expect(desktop.getByRole("link", { name, exact: true })).toBeVisible();
    const phone = await browser.newContext({
      ...iphone,
      baseURL: desktop.url(),
      locale: "en-US",
      storageState: await desktop.context().storageState(),
    });
    try {
      const page = await phone.newPage();
      await page.goto(desktop.url());
      const project = page.getByRole("link", { name, exact: true });
      await expect(project).toBeInViewport();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
        iphone.viewport.width,
      );
      await project.tap();
      const board = page.locator(".v-crumb__board");
      await expect(board).toHaveText("Board 1", { timeout: 30_000 });
      await board.tap();
      await page.getByRole("menuitemcheckbox", { name: "Checkout" }).tap();
      await expect(board).toHaveText("Checkout");

      const first = page.locator(`[data-node-id="${cart.frameId}"]`);
      // Wait for the initial fit before measuring the effect of the pinch.
      await expect.poll(async () => (await first.boundingBox())?.x).toBeCloseTo(48, 1);
      const layer = page.locator(".cv__layer");
      const zoom = () => layer.evaluate((el) => Number(el.style.getPropertyValue("--zoom")));
      const before = await zoom();
      const { x, y } = await center(first);
      const cdp = await phone.newCDPSession(page);
      const fingers = (radius: number) => [
        { id: 1, x: x - radius, y },
        { id: 2, x: x + radius, y },
      ];
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: fingers(50) });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: fingers(80) });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await expect.poll(zoom).toBeGreaterThan(before * 1.4);
      await page.touchscreen.tap(x, y);

      await expect(page).toHaveURL(`/p/${projectId}/proto/${boardId}?frame=${cart.frameId}`);
      const frame = page.locator("[data-current] iframe");
      await expect(frame).toHaveJSProperty("offsetWidth", iphone.viewport.width, {
        timeout: 30_000,
      });
      await expect(frame).toHaveJSProperty("offsetHeight", iphone.viewport.height);
      await expect(page.locator(".pv-bar, .pv-foot")).toHaveCount(0);
      const current = frame.contentFrame();
      await current.getByRole("button", { name: "Pay" }).tap();
      await expect(current.getByRole("heading", { name: "Paid" })).toBeVisible({ timeout: 30_000 });
      await page.getByRole("button", { name: "Prototype controls" }).tap();
      await page.getByRole("button", { name: "Close", exact: true }).tap();

      await expect(page).toHaveURL(`/p/${projectId}?board=${boardId}&frame=${receipt.frameId}`);
      await expect(board).toHaveText("Checkout", { timeout: 30_000 });
      const last = page.locator(`[data-node-id="${receipt.frameId}"]`);
      const canvas = await center(page.locator(".cv"));
      await expect
        .poll(async () => {
          const point = await center(last);
          return Math.hypot(point.x - canvas.x, point.y - canvas.y);
        })
        .toBeLessThan(1);
    } finally {
      await phone.close();
    }
  } finally {
    await room.close();
  }
});
