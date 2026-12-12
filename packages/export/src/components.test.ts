import { componentSourceDocId } from "@virta/schema";
import { expect, it } from "vitest";
import { runExportWithAssets } from "./pipeline";
import { cardId, catalog, docId, fixture } from "./test/fixture";

it("exports only reachable project and pinned masters, with local assets and imports", async () => {
  const { tree } = await runExportWithAssets(fixture(), catalog);
  expect(tree.get("components/index.js")).toBe(
    'import "./shop-card.js";\nimport "./lib-badge.js";\n',
  );
  expect(tree.get("components/lib-badge.js")).toContain("Pinned");
  expect(tree.get("components/shop-card.js")).not.toMatch(/data-vid|overridden|asset:\/\//);
  expect(tree.get("components/shop-card.js")).toContain("../assets/brand.svg");
  expect(tree.get("components/shop-card.css")).toContain(
    'shop-card {display:grid; background-image:url("../assets/brand.svg")}',
  );
  expect(tree.get("components/engine.js")).toContain("register");
  expect(tree.get("components/engine.js")).not.toMatch(/VirtaComponents|@virta\//);
  expect([...tree.keys()].join(" ")).not.toContain("unused");
  expect(tree.get("pages/home.html")).toContain('src="../assets/vendor.js" integrity="sha256-');
  expect(tree.get("assets/vendor.js")).toEqual(
    catalog.assets.get("135fb8a3-4f4f-4132-a716-cda372ca2765")!.bytes,
  );
});

it("retains template vids on request and requires only reachable checkpoints", async () => {
  const input = fixture();
  const { tree } = await runExportWithAssets(input, catalog, { keepVids: true });
  expect(tree.get("components/shop-card.js")).toContain("data-vid");
  const sources = new Map(input.sources);
  sources.delete(componentSourceDocId(docId, cardId));
  await expect(runExportWithAssets({ ...input, sources }, catalog)).rejects.toThrow(
    "Missing component source",
  );
});

it("publishes the shared asset once and keeps credentials and storage keys out of every file", async () => {
  const paths: string[] = [];
  const { tree } = await runExportWithAssets(
    fixture(),
    catalog,
    {},
    {
      baseUrl: "https://cdn.test/export",
      put(path) {
        paths.push(path);
        return Promise.resolve();
      },
    },
  );
  expect(paths).toHaveLength(2);
  const logo = paths.find((path) => path.endsWith(".svg"));
  expect(logo).toBeDefined();
  for (const path of ["pages/home.html", "components/shop-card.js", "components/shop-card.css"]) {
    expect(tree.get(path)).toContain(`https://cdn.test/export/${logo}`);
  }
  expect([...tree.keys()].some((path) => path.startsWith("assets/"))).toBe(false);
  expect([...tree.values()].join(" ")).not.toMatch(/asset:\/\/|X-Amz-|signature=|ws\//i);
});
