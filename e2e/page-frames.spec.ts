import { expect, type FrameLocator } from "@playwright/test";
import { addFrame, editorOptions, test, writeTab } from "./helpers/editor";
import { embeddedPage } from "./helpers/page-frames";

test.use(editorOptions);

function guestText(host: FrameLocator) {
  return host
    .frameLocator('iframe[src^="blob:"]')
    .getByText("Emerald guest document", { exact: true });
}

test("Allow embedded frames enables a blob iframe on the canvas, in Present and on a public link", async ({
  page,
  browser,
  newProject,
}) => {
  test.setTimeout(210_000);
  await newProject("Embedded frames");
  const canvas = await addFrame(page, embeddedPage.html);
  await expect(canvas.getByText("Frame host")).toBeVisible({ timeout: 30_000 });
  await writeTab(page, "JS", embeddedPage.js);
  // Wait for the browser to reject the navigation before checking the child document.
  await expect(canvas.locator('iframe[src^="blob:"]')).toHaveAttribute("data-blocked", "yes", {
    timeout: 30_000,
  });
  await expect(guestText(canvas)).toBeHidden();

  await page.getByRole("tab", { name: "Design", exact: true }).click();
  const toggle = page.getByRole("switch", { name: "Allow embedded frames" });
  await expect(toggle).not.toBeChecked();
  await toggle.check({ force: true });
  await expect(guestText(canvas)).toBeVisible({ timeout: 30_000 });
  const shell = page.getByRole("region", { name: "Project editor" });
  await expect(shell.getByRole("status").filter({ hasText: "Saved" })).toBeVisible({
    timeout: 30_000,
  });

  const [viewer] = await Promise.all([
    page.context().waitForEvent("page"),
    shell.getByRole("button", { name: "Present", exact: true }).first().click(),
  ]);
  await expect(viewer).toHaveURL(/\/proto\//);
  await expect(guestText(viewer.frameLocator("[data-current] iframe"))).toBeVisible({
    timeout: 30_000,
  });
  await viewer.close();
  await page.bringToFront();

  await page.getByRole("button", { name: "Share", exact: true }).click();
  const links = page.getByRole("dialog", { name: /^Share / });
  await links.getByRole("button", { name: "New link" }).click();
  await links
    .getByRole("radiogroup", { name: "Starting screen" })
    .getByRole("radio", { name: "Prototype" })
    .click();
  await links.getByRole("button", { name: "Create link" }).click();
  const url = await links
    .getByRole("textbox", { name: "Copy before closing. This link is shown only once." })
    .inputValue();
  const guest = await browser.newPage({ locale: "en-US" });
  try {
    await guest.goto(url);
    await expect(guestText(guest.frameLocator("[data-current] iframe"))).toBeVisible({
      timeout: 30_000,
    });
  } finally {
    await guest.close();
  }
});
