import { expect, test } from "@playwright/test";

const INVENTORY = [
  "Typography",
  "Buttons",
  "Tool buttons",
  "Inputs",
  "Toggle, checkbox, segmented, tabs",
  "Card, list and rows",
  "Badges, chips, dots, swatches, kbd",
  "Avatars",
  "Table",
  "Section and prop",
  "Empty state",
  "Tooltip",
  "Popover and menu",
  "Radial menu",
  "Modal, drawer, page, toast",
  "Icons",
];

test("the gallery lists every component group in light and dark", async ({ page }) => {
  await page.goto("/dev/ui");
  for (const pane of ["light", "dark"]) {
    for (const title of INVENTORY) {
      await expect(
        page.locator(`[data-gallery-pane=${pane}] [data-gallery-block="${title}"]`),
        `${pane}: ${title}`,
      ).toHaveCount(1);
    }
  }
});
