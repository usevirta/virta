import { once } from "node:events";
import { createServer } from "node:http";
import { chromium } from "@playwright/test";
import { expect, it } from "vitest";
import { flowFixture } from "../flows.fixture";
import { runExport } from "../pipeline";
import { compileUtilities, emailFixture } from "../test/email-fixture";

const types: Record<string, string> = {
  html: "text/html; charset=utf-8",
  css: "text/css",
  js: "text/javascript",
  svg: "image/svg+xml",
};

it("serves static exports under a prefix with no missing resources", async () => {
  const rich = await runExport(emailFixture(), { profile: "static" }, compileUtilities);
  const flow = await runExport(flowFixture(), { profile: "static", staticLinks: true });
  const folders = new Map([
    ["shop", rich],
    ["flow", flow],
  ]);
  const server = createServer((req, res) => {
    const [, folder, ...parts] = new URL(req.url ?? "/", "http://localhost").pathname.split("/");
    const path = parts.join("/") || "index.html";
    const file = folders.get(folder ?? "")?.tree.get(path);
    if (file === undefined) {
      res.writeHead(404).end();
      return;
    }
    res
      .writeHead(200, {
        "content-type": types[path.split(".").at(-1)!] ?? "application/octet-stream",
      })
      .end(file);
  });
  const browser = await chromium.launch();
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing HTTP address");
    const origin = `http://127.0.0.1:${address.port}`;
    const page = await browser.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("requestfailed", (req) => errors.push(req.url()));
    page.on("response", (response) => {
      if (response.status() >= 400) errors.push(response.url());
    });
    for (const [folder, { pages }] of folders) {
      const prefix = `${origin}/${folder}/`;
      await page.goto(prefix + "_pages.html");
      expect(await page.locator("a").count()).toBe(pages.length);
      for (const path of ["", ...pages.map((p) => p.path)]) {
        await page.goto(prefix + path);
        if (!path)
          await page.waitForURL(
            prefix + (folder === "shop" ? "pages/home.html" : "pages/cafe.html"),
          );
        if (path.startsWith("emails/")) {
          expect(await page.locator("p").textContent()).toBe("Hello");
          expect(await page.locator("strong").textContent()).toBe("Pinned");
        } else if (folder === "shop") {
          await page.locator('shop-card[data-ready="yes"] img').waitFor({ state: "attached" });
          await expect
            .poll(() => page.locator("shop-card img").getAttribute("src"))
            .toBe("../assets/brand.svg");
          expect(await page.locator("html").getAttribute("data-imported")).toBe("yes");
        } else if (path.endsWith("cafe-2.html")) {
          expect(await page.locator("h1").textContent()).toBe("Done");
        } else {
          await page.getByText("Next", { exact: true }).click();
          await page.waitForURL(prefix + "pages/cafe-2.html");
        }
      }
    }
    expect(errors).toEqual([]);
  } finally {
    await browser.close();
    server.close();
  }
});
