import { expect, test } from "@playwright/test";
import { flowFixture } from "../packages/export/src/flows.fixture";
import { runExport } from "../packages/export/src/index";

test("static flow clicks navigate between the actual exported files", async ({ page }) => {
  const { tree } = await runExport(flowFixture(), { staticLinks: true });
  const origin = "https://export.test";
  await page.route(origin + "/**", async (route) => {
    const path = new URL(route.request().url()).pathname.slice(1);
    const file = tree.get(path);
    await route.fulfill({
      contentType: path.endsWith(".html")
        ? "text/html"
        : path.endsWith(".css")
          ? "text/css"
          : "text/javascript",
      body: typeof file === "string" ? file : "",
    });
  });
  for (const role of ["link", "button"] as const) {
    await page.goto(origin + "/pages/cafe.html");
    await page.getByRole(role, { name: role === "link" ? "Next" : "Pay" }).click();
    await expect(page).toHaveURL(origin + "/pages/cafe-2.html");
    await expect(page.getByRole("heading")).toHaveText("Done");
  }
});
