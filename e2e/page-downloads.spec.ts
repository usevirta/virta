import { expect } from "@playwright/test";
import { addFrame, editorOptions, test, writeTab } from "./helpers/editor";

test.use(editorOptions);

const generator = {
  html: '<main data-vid="main0001"><button data-vid="save0001" type="button">Save PNG</button></main>',
  js: `const button = document.querySelector("button");
button.dataset.ready = "yes";
button.addEventListener("click", () => {
  const canvas = document.createElement("canvas");
  canvas.width = 4;
  canvas.height = 4;
  canvas.getContext("2d").fillRect(0, 0, 4, 4);
  canvas.toBlob((blob) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.download = "card-torino.png";
    link.href = url;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }, "image/png");
});`,
};

test("a page saves the file it generates from Present", async ({ page, newProject }) => {
  test.setTimeout(180_000);
  await newProject("Page downloads");
  const shell = page.getByRole("region", { name: "Project editor" });
  const canvas = await addFrame(page, generator.html);
  await expect(canvas.getByText("Save PNG")).toBeVisible({ timeout: 30_000 });
  await writeTab(page, "JS", generator.js);
  await expect(canvas.locator('button[data-ready="yes"]')).toBeVisible({ timeout: 30_000 });
  await expect(shell.getByRole("status").filter({ hasText: "Saved" })).toBeVisible({
    timeout: 30_000,
  });

  const [viewer] = await Promise.all([
    page.context().waitForEvent("page"),
    shell.getByRole("button", { name: "Present", exact: true }).first().click(),
  ]);
  await expect(viewer).toHaveURL(/\/proto\//);
  const button = viewer.frameLocator("[data-current] iframe").getByRole("button", {
    name: "Save PNG",
  });
  await expect(button).toHaveAttribute("data-ready", "yes", { timeout: 30_000 });
  const [download] = await Promise.all([viewer.waitForEvent("download"), button.click()]);
  expect(download.suggestedFilename()).toBe("card-torino.png");
  const bytes = await (await download.createReadStream()).toArray();
  expect(Buffer.concat(bytes).subarray(1, 4).toString()).toBe("PNG");
});
