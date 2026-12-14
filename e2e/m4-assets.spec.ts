import { readFile } from "node:fs/promises";
import { expect, type Frame, type Page } from "@playwright/test";
import {
  addFrame,
  closeDrawer,
  editElement,
  editorOptions,
  openTokens,
  test,
  writeTab,
} from "./helpers/editor";

test.use(editorOptions);

const renderOrigin = new URL(
  process.env["VITE_RENDER_ORIGIN_URL"] ||
    process.env["RENDER_ORIGIN_URL"] ||
    `http://localhost:${process.env["RENDER_ORIGIN_PORT"] ?? "3105"}`,
).origin;

async function png(page: Page, width: number) {
  const data = await page.evaluate<string>(`(() => {
    const size = ${width};
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = 16;
    const context = canvas.getContext("2d");
    context.fillStyle = size === 16 ? "navy" : "orange";
    context.fillRect(0, 0, size, 16);
    return canvas.toDataURL();
  })()`);
  return {
    name: `brand-${width}.png`,
    mimeType: "image/png",
    buffer: Buffer.from(data.slice(data.indexOf(",") + 1), "base64"),
  };
}

// Decode the actual computed background, including the newly signed URL after replacement.
async function backgroundWidth(frame: Frame, selector: "h1" | "p") {
  return frame.evaluate<number>(`(async () => {
    const node = document.querySelector("${selector}");
    if (!node) return 0;
    const background = getComputedStyle(node).backgroundImage;
    if (!background.startsWith('url("http')) return 0;
    const image = new Image();
    image.src = background.slice(5, -2);
    await image.decode().catch(() => undefined);
    return image.naturalWidth;
  })()`);
}

test("workspace assets render through the render origin and track their usages", async ({
  page,
  newProject,
}) => {
  test.setTimeout(180_000);
  await newProject("Assets");
  const requests: URL[] = [];
  page.on("request", (request) => {
    if (!/^https?:/.test(request.url()) || request.frame() === page.mainFrame()) return;
    if (["image", "font", "fetch", "media", "xhr"].includes(request.resourceType())) {
      requests.push(new URL(request.url()));
    }
  });

  const content = await addFrame(
    page,
    '<h1 data-vid="hd1a2b3c">Brand</h1><p data-vid="pa1a2b3c">Logo</p><virta-icon name="ui/star"></virta-icon>',
  );
  const heading = content.getByRole("heading", { name: "Brand" });
  await expect(heading).toBeVisible({ timeout: 15_000 });
  const frame = await (await content.owner().elementHandle()).contentFrame();
  if (!frame) throw new Error("Missing brand frame");
  const original = await png(page, 16);
  const drawer = page.getByRole("dialog", { name: "Assets", exact: true });
  const upload = drawer.getByTestId("assets-file");
  const card = (name: string) => drawer.getByRole("listitem").getByText(name, { exact: true });
  const manage = async () => {
    await page.getByRole("tab", { name: "Assets", exact: true }).click();
    await page.getByRole("button", { name: "Manage assets" }).click();
    await expect(drawer).toBeVisible();
  };

  await test.step("upload and pick a PNG as the heading background", async () => {
    await manage();
    await upload.setInputFiles(original);
    await expect(card(original.name)).toBeVisible();
    await closeDrawer(drawer);
    await editElement(page, heading);
    await page.getByRole("button", { name: "Choose from assets" }).click();
    await page
      .getByRole("dialog", { name: "Choose an asset" })
      .getByRole("listitem")
      .getByText(original.name)
      .click();
    await expect.poll(() => backgroundWidth(frame, "h1"), { timeout: 15_000 }).toBe(16);
  });

  await test.step("deduplicate the bytes and set an alias", async () => {
    await manage();
    const ticket = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        response.url().endsWith("/assets/upload-requests"),
    );
    await upload.setInputFiles(original);
    expect(await (await ticket).json()).toMatchObject({ status: "exists" });
    await expect(drawer.getByText("Already in your workspace.")).toBeVisible();
    // The bytes are stored once; the second upload only adds another named reference to them.
    await expect(card(original.name)).toHaveCount(2);
    await card(original.name).first().click();
    await drawer.getByRole("textbox", { name: "Alias" }).fill("logo");
    await drawer.getByRole("button", { name: "Save alias" }).click();
    // The alias field hint repeats the reference: check the saved one, shown first.
    await expect(drawer.getByText("asset://@logo", { exact: true }).first()).toBeVisible();
    await closeDrawer(drawer);
  });

  await test.step("only the CSS alias follows a replacement", async () => {
    await writeTab(page, "CSS", 'p { background-image: url("asset://@logo"); }');
    await expect.poll(() => backgroundWidth(frame, "p"), { timeout: 15_000 }).toBe(16);
    await manage();
    await card(original.name).first().click();
    const replacement = await png(page, 32);
    await drawer.getByTestId("assets-replace-file").setInputFiles(replacement);
    await expect(drawer.getByRole("tablist", { name: replacement.name })).toBeVisible();
    await closeDrawer(drawer);
    await expect.poll(() => backgroundWidth(frame, "p"), { timeout: 15_000 }).toBe(32);
    await expect.poll(() => backgroundWidth(frame, "h1")).toBe(16);
  });

  await test.step("use an uploaded font in a text style", async () => {
    await manage();
    await upload.setInputFiles({
      name: "Specimen.woff2",
      mimeType: "font/woff2",
      buffer: await readFile(
        "apps/web/node_modules/@fontsource/instrument-serif/files/instrument-serif-latin-400-normal.woff2",
      ),
    });
    await expect(card("Specimen.woff2")).toBeVisible();
    await closeDrawer(drawer);
    const tokens = await openTokens(page);
    await tokens.getByRole("radio", { name: "Text styles" }).click();
    await tokens.getByRole("button", { name: "New text style" }).click();
    await tokens.getByLabel("Uploaded families").selectOption("Specimen");
    await expect(tokens.getByLabel("Font family, new-text-style", { exact: true })).toHaveValue(
      '"Specimen"',
    );
    await closeDrawer(tokens);
    await page.getByRole("tab", { name: "Design", exact: true }).click();
    await page
      .getByRole("combobox", { name: "Text style", exact: true })
      .selectOption({ label: "new-text-style · 16/24" });
    await expect(heading).toHaveCSS("font-family", "Specimen");
    await expect
      .poll(() =>
        frame.evaluate<number>('document.fonts.load("16px Specimen").then(faces => faces.length)'),
      )
      .toBe(1);
  });

  await test.step("sanitize a scripted SVG before inlining it as an icon", async () => {
    await manage();
    await drawer.getByRole("button", { name: /Icon sets/ }).click();
    await drawer.getByRole("textbox", { name: "Set name" }).fill("ui");
    await drawer.getByRole("button", { name: "Create set" }).click();
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><script>document.title="unsafe"</script><path d="M8 0L16 16H0Z"/></svg>';
    const [served] = await Promise.all([
      page.waitForResponse(
        (response) =>
          response.frame() !== page.mainFrame() &&
          response.request().resourceType() === "fetch" &&
          response.headers()["content-type"]?.startsWith("image/svg+xml") === true,
        { timeout: 45_000 },
      ),
      drawer
        .getByLabel("Upload SVGs")
        .setInputFiles({ name: "star.svg", mimeType: "image/svg+xml", buffer: Buffer.from(svg) }),
    ]);
    await expect(drawer.getByRole("button", { name: "Remove star" })).toBeVisible({
      timeout: 45_000,
    });
    await closeDrawer(drawer);
    const body = await served.text();
    expect(body).toContain("<path");
    expect(body).not.toMatch(/<script|unsafe/i);
    const icon = content.locator('virta-icon[name="ui/star"] svg');
    await expect(icon.locator("path")).toBeVisible();
    await expect(icon.locator("script")).toHaveCount(0);
  });

  await test.step("show the page using the replacement via its alias", async () => {
    await manage();
    await card("brand-32.png").click();
    await drawer.getByRole("tab", { name: /Where used/ }).click();
    await expect(drawer.getByRole("button", { name: /Brand.*@logo/ })).toBeVisible();
  });

  expect(new Set(requests.map((url) => url.origin))).toEqual(new Set([renderOrigin]));
  expect(new Set(requests.map((url) => url.pathname)).size).toBeGreaterThanOrEqual(4);
});
