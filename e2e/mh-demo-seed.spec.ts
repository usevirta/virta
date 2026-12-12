import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, test } from "@playwright/test";
import { catalog } from "../apps/api/src/demo/content";
import { magicLinkFor } from "./helpers/mail";

test.use({ locale: "en-US", viewport: { width: 1920, height: 1080 } });
test("rebuilds the demo and presents each reviewed project", async ({ page, context, request }) => {
  test.setTimeout(360000);
  const email = "maya@virta-demo.test";
  for (let run = 0; run < 2; run++) {
    const { stdout } = await promisify(execFile)("pnpm", ["seed:demo"], { timeout: 150000 });
    expect(stdout).toContain(email);
  }
  await page.goto(await magicLinkFor(request, email));
  await expect(page).toHaveURL(/\/w\/virta-demo/);
  const errors: string[] = [];
  context.on("console", (message) => {
    // Chromium reports the script-free smart animate overlay (sandbox="") with this message.
    if (
      message.type() === "error" &&
      !message.text().startsWith("Blocked script execution in 'about:srcdoc'")
    )
      errors.push(message.text());
  });
  context.on("weberror", (event) => errors.push(event.error().message));
  for (const { name } of Object.values(catalog)) {
    await test.step(name, async () => {
      await page.goto("/w/virta-demo");
      await page.getByRole("link", { name }).click();
      const shell = page.getByRole("region", { name: "Project editor" });
      await expect(shell.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
      await shell.getByRole("button", { name: "Zoom to fit" }).click();
      const frames = page.locator("[data-node-type=frame]");
      await expect(frames).toHaveCount(
        name === catalog.ridge.name ? 6 : name === catalog.relay.name ? 4 : 2,
      );
      for (const frame of await frames.all()) {
        await expect(frame.frameLocator("iframe").locator('[data-vid="next0001"]')).toBeVisible({
          timeout: 20000,
        });
      }
      await shell.getByRole("button", { name: "Comment", exact: true }).click();
      await page.locator(".cm-filter").getByRole("button", { name: "Comments" }).click();
      await expect(page.locator(".cm-entry")).toHaveCount(2);
      await page.keyboard.press("Escape");
      const [viewer] = await Promise.all([
        context.waitForEvent("page"),
        shell.getByRole("button", { name: "Present", exact: true }).first().click(),
      ]);
      await expect(viewer).toHaveURL(/\/proto\//);
      const current = viewer.frameLocator("[data-current] iframe");
      const title = current.locator("h1");
      await expect(title).toBeVisible({ timeout: 20000 });
      await expect(viewer.getByRole("button", { name: /Open comment by/i })).toBeVisible();
      const first = await title.innerText();
      await current.locator('[data-vid="next0001"]').click();
      await expect(title).not.toHaveText(first);
      await expect(title).toBeVisible();
      await viewer.close();
      expect(errors).toEqual([]);
    });
  }
});
