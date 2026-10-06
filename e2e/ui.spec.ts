import { expect, test } from "@playwright/test";

test.describe("UI gallery", () => {
  test("switches the theme without reloading and caches the choice", async ({ page, context }) => {
    await page.emulateMedia({ colorScheme: "light" });
    let loads = 0;
    page.on("load", () => {
      loads += 1;
    });
    await page.goto("/dev/ui");
    const group = page.getByRole("radiogroup", { name: "Page theme" });

    await group.getByRole("radio", { name: "Dark" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(page.locator("body")).toHaveCSS("background-color", "rgb(16, 18, 21)");
    const state = await context.storageState();
    const stored = state.origins.flatMap((origin) => origin.localStorage);
    expect(stored).toContainEqual({ name: "virta.theme", value: "dark" });

    await group.getByRole("radio", { name: "Light" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    expect(loads).toBe(1);
  });

  test("system follows the emulated color scheme live", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.goto("/dev/ui");
    await page
      .getByRole("radiogroup", { name: "Page theme" })
      .getByRole("radio", { name: "System" })
      .click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  });

  test("restores the cached theme on the next visit before rendering", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript("localStorage.setItem('virta.theme', 'dark')");
    await page.goto("/dev/ui");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  });

  test("overlays open without animation when reduced motion is requested", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/dev/ui");
    await page.getByRole("button", { name: "Open modal" }).first().click();
    const modal = page.getByRole("dialog", { name: "Rename board" });
    await expect(modal).toBeVisible();
    const duration: unknown = await page.evaluate(
      "getComputedStyle(document.querySelector('[role=dialog]')).animationDuration",
    );
    expect(parseFloat(String(duration))).toBeLessThan(0.001);
    await expect(modal).toHaveCSS("opacity", "1");
  });

  test("overlays animate when reduced motion is not requested", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.goto("/dev/ui");
    await page.getByRole("button", { name: "Open modal" }).first().click();
    const modal = page.getByRole("dialog", { name: "Rename board" });
    await expect(modal).toBeVisible();
    await expect(modal).toHaveCSS("animation-duration", "0.36s");
  });
});
