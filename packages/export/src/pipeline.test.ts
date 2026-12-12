import {
  addPage,
  createPageSourceDoc,
  createProjectDoc,
  ImportId,
  Page,
  projectDoc,
  AssetId,
} from "@virta/schema";
import { expect, it } from "vitest";
import * as Y from "yjs";
import { relativeTo, runExport } from "./index";

const first = "000000000001";
const assetId = AssetId.parse("135fb8a3-4f4f-4132-a716-cda372ca2765");

function fixture(names = ["Café", "Café", "Café 2"], reverse = false, withImport = false) {
  const root = createProjectDoc(
    {
      libraryPrefix: "shop",
      settings: {
        breakpoints: [{ id: "desktop", name: "Desktop", width: 1280 }],
        defaultBreakpointId: "desktop",
        visualEditor: { writeTailwind: false },
      },
    },
    "system",
  );
  const project = projectDoc(root);
  if (withImport)
    project.imports.set(
      ImportId.parse("library00001"),
      {
        kind: "css",
        assetId,
        sha256: "a".repeat(64),
        origins: ["https://render.virta.test"],
      },
      "system",
    );
  const sources = new Map<string, Uint8Array>();
  const entries = [...names, "Email"].map((name, i) =>
    Page.parse({
      id: String(i + 1).padStart(12, "0"),
      name,
      sourceDocId: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      kind: i === names.length ? "email" : i ? "fragment" : "screen",
      deterministic: false,
      meta: { title: "A & B", tags: [{ name: "description", content: "Sale" }] },
      attachments: [],
      datasets: { sale: { items: ["A & B", "<b>"] }, empty: { items: [] } },
    }),
  );
  for (const page of reverse ? entries.reverse() : entries) {
    addPage(project, page, "system");
    if (page.kind === "email") continue;
    const source = createPageSourceDoc(
      {
        html: '<p data-vid="abcdefgh" class="virta-abcdefgh">{{#items}}{{.}}{{/items}}</p>',
        css: "p { color: red }",
        managedCss: ".virta-abcdefgh { color: var(--accent) }",
        js: `document.title = "${page.id}"`,
      },
      "system",
    );
    sources.set(page.sourceDocId, Y.encodeStateAsUpdate(source));
    source.destroy();
  }
  const state = Y.encodeStateAsUpdate(root);
  root.destroy();
  return { root: { docId: "ad950fa6-f226-43c6-a9bf-593f97521a71", state }, sources };
}

it("composes relative links and managed styles without leaking editor resources", () => {
  const { tree: files, pages } = runExport({
    ...fixture(undefined, false, true),
    libraryStyles: ["styles/shop.css"],
    resolveAsset: (ref) =>
      ref.kind === "id" && ref.id === assetId ? "../assets/sale.css" : undefined,
  });
  expect(pages).toEqual([
    { id: first, slug: "cafe", path: "pages/cafe.html" },
    { id: "000000000002", slug: "cafe-2", path: "pages/cafe-2.html" },
    { id: "000000000003", slug: "cafe-2-2", path: "pages/cafe-2-2.html" },
  ]);
  expect([...files.keys()]).toEqual([
    "pages/cafe.html",
    "pages/cafe-2.html",
    "pages/cafe-2-2.html",
    "components/index.js",
    "tokens/tokens.css",
  ]);
  expect(files.get("pages/cafe.html")).toMatchInlineSnapshot(`
    "<!doctype html>
    <html>
    <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>A &amp; B</title>
    <meta name="description" content="Sale">
    <style>:where(*, *::before, *::after) { box-sizing: border-box; }
    :where(html) { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
    :where(body) { margin: 0; }</style>
    <link rel="stylesheet" href="../tokens/tokens.css">
    <link rel="stylesheet" href="../styles/shop.css">
    <link rel="stylesheet" href="../assets/sale.css" integrity="sha256-qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqo=" crossorigin="anonymous">
    <script type="module" src="../components/index.js"></script>
    <style>p { color: red }</style>
    <style>.virta-abcdefgh { color: var(--accent) }</style>
    </head>
    <body><p class="virta-abcdefgh">{{#items}}{{.}}{{/items}}</p><script type="module">document.title = "000000000001"</script></body></html>"
  `);
  for (const { path } of pages) {
    const html = files.get(path);
    expect(html).not.toMatch(
      /data-vid|data-virta-|render\.virta\.test|\/runtime\/|Content-Security-Policy/i,
    );
    expect(html).toContain("{{#items}}");
  }
});

it("retains vids independently of resolving a named dataset on one page", () => {
  const input = fixture();
  const { tree: files } = runExport(input, { keepVids: true, datasets: { [first]: "sale" } });
  expect(files.get("pages/cafe.html")).toContain(
    '<p data-vid="abcdefgh" class="virta-abcdefgh">A &amp; B&lt;b&gt;</p>',
  );
  expect(files.get("pages/cafe-2.html")).toContain("{{#items}}");
  expect(
    runExport(input, { datasets: { [first]: "empty" } }).tree.get("pages/cafe.html"),
  ).toContain('<p class="virta-abcdefgh"></p>');
  expect(() => runExport(input, { datasets: { [first]: "missing" } })).toThrow(
    expect.objectContaining({ code: "validation" }),
  );
});

it("allocates safe, unique filenames independently of insertion order", () => {
  const names = ["../", "☀", "PAGE-2", "CON", "page", "Page", "a".repeat(400)];
  const result = runExport(fixture(names));
  const files = result.tree;
  expect(result).toEqual(runExport(fixture(names, true)));
  expect(files.size).toBe(names.length + 2);
  for (const { path } of result.pages) expect(path).toMatch(/^pages\/[a-z0-9-]{1,105}\.html$/);
  expect(files.has("pages/con.html")).toBe(false);
});

it("fails on an incomplete cut instead of exporting blank content", () => {
  expect(() => runExport({ ...fixture(), sources: new Map() })).toThrow(
    expect.objectContaining({ code: "conflict" }),
  );
});

it("requires a resolver for pinned imports and rejects unresolved imports", () => {
  const input = fixture(["Sale"], false, true);
  expect(() => runExport(input)).toThrow("Pinned imports require resolveAsset");
  expect(() => runExport({ ...input, resolveAsset: () => undefined })).toThrow(assetId);
});

it("fails when a page references an asset without a resolver", () => {
  const input = fixture(["Sale"]);
  const source = createPageSourceDoc({ html: '<img src="asset://@logo">' }, "system");
  input.sources.set(input.sources.keys().next().value!, Y.encodeStateAsUpdate(source));
  source.destroy();
  expect(() => runExport(input)).toThrow("resolveAsset failed for asset://@logo");
});

it("links files from nested, sibling and root paths", () => {
  expect(relativeTo("pages/en/home.html", "tokens/main.css")).toBe("../../tokens/main.css");
  expect(relativeTo("pages/home.html", "pages/help.html")).toBe("help.html");
  expect(relativeTo("index.html", "pages/home.html")).toBe("pages/home.html");
});
