import { expect, it } from "vitest";
import { ExportManifest, runExport } from "../index";
import { compileUtilities, emailFixture } from "../test/email-fixture";

it("moves sources together and serves local assets from the public root", async () => {
  const { tree, pages } = await runExport(emailFixture(), { profile: "vite" }, compileUtilities);
  const manifest = ExportManifest.parse(JSON.parse(String(tree.get("virta.json"))));
  for (const { id, path } of pages) {
    expect(manifest.pageFiles[id]).toBe(path);
    expect(tree.has(path)).toBe(true);
  }
  expect(tree.has("public/assets/brand.svg")).toBe(true);
  expect(tree.has("public/assets/vendor.js")).toBe(true);
  expect(tree.has("src/styles/tailwind.css")).toBe(true);
  expect(tree.has("src/tokens/tokens.json")).toBe(true);
  expect(tree.get("src/components/shop-card.js")).toContain("/assets/brand.svg");
  expect(tree.get("src/pages/home.html")).toContain("../components/index.js");
  expect(tree.get("src/pages/home.html")).toContain('"/assets/vendor.js"');
  expect(tree.get("src/pages/home.html")).toContain("../tokens/tokens.css");
  expect(tree.has("pages/home.html")).toBe(false);
});
