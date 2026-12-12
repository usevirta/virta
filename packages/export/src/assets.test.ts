import { AssetId, IconSetId, createProjectDoc, projectDoc } from "@virta/schema";
import { editFontFace } from "@virta/schema/ops";
import { expect, it, vi } from "vitest";
import { createAssetExport } from "./assets";
import { exportTokens } from "./tokens";
import type { FileTree } from "./file-tree";

const image = { name: "../Café.PNG", mime: "image/png", bytes: Uint8Array.of(1) };
const catalog = {
  assets: new Map([
    ["a", image],
    ["b", { ...image, bytes: Uint8Array.of(2) }],
    ["unused", image],
  ]),
  aliases: new Map([["logo", "a"]]),
};

it("allocates only referenced files and shares one path across aliases and sources", async () => {
  const stage = createAssetExport(catalog);
  expect(stage.resolveAsset({ kind: "alias", alias: "logo" }, "pages/home.html")).toBe(
    "../assets/cafe.png",
  );
  expect(stage.resolveAsset({ kind: "id", id: "a" }, "components/card.js")).toBe(
    "../assets/cafe.png",
  );
  expect(stage.resolveAsset({ kind: "id", id: "b" }, "pages/en/home.html")).toBe(
    "../../assets/cafe-2.png",
  );
  const tree: FileTree = new Map();
  await stage.finish(tree);
  expect([...tree]).toEqual([
    ["assets/cafe.png", image.bytes],
    ["assets/cafe-2.png", Uint8Array.of(2)],
  ]);
  expect(() => stage.resolveAsset({ kind: "alias", alias: "gone" }, "index.html")).toThrow("@gone");
});

it("publishes only referenced bytes under immutable public paths and propagates upload errors", async () => {
  const put = vi.fn((_path: string, _bytes: Uint8Array, _mime: string) =>
    Promise.resolve("https://private.test/?signature=secret"),
  );
  const stage = createAssetExport(catalog, {
    baseUrl: "https://cdn.test/ws/project",
    put: async (...args) => {
      await put(...args);
    },
  });
  const url = stage.resolveAsset({ kind: "id", id: "a" }, "pages/home.html");
  expect(url).toMatch(/^https:\/\/cdn\.test\/ws\/project\/assets\/[a-f0-9]{64}\.png$/);
  expect(put).not.toHaveBeenCalled();
  const tree: FileTree = new Map();
  await stage.finish(tree);
  expect(put).toHaveBeenCalledWith(
    url.slice("https://cdn.test/ws/project/".length),
    image.bytes,
    image.mime,
  );
  expect(tree.size).toBe(0);
  put.mockRejectedValueOnce(new Error("denied"));
  await expect(stage.finish(tree)).rejects.toThrow("denied");
});

it.each([
  "http://cdn.test",
  "https://user:secret@cdn.test",
  "https://cdn.test/?sig=private",
  "https://cdn.test/#secret",
  "https://cdn.test/../ws",
])("rejects unsafe public prefixes %s", (baseUrl) => {
  expect(() => createAssetExport(catalog, { baseUrl, put: vi.fn() })).toThrow();
});

it("resolves used font faces and individual icons without embedding the editor runtime", () => {
  const doc = createProjectDoc(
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
  const project = projectDoc(doc);
  const font = AssetId.parse("135fb8a3-4f4f-4132-a716-cda372ca2765");
  const icon = AssetId.parse("135fb8a3-4f4f-4132-a716-cda372ca2766");
  const unused = AssetId.parse("135fb8a3-4f4f-4132-a716-cda372ca2767");
  editFontFace(project, font, "Inter", {}, "system");
  editFontFace(project, unused, "Unused", {}, "system");
  const id = IconSetId.parse("icons0000001");
  project.library
    .record("iconSets")!
    .set(id, { id, name: "ui", icons: { ok: icon, no: unused } }, "system");
  const tree: FileTree = new Map();
  const resolveAsset = vi.fn(() => "../assets/file");
  exportTokens(
    project,
    tree,
    { resolveAsset },
    ['<virta-icon name="ui/ok"></virta-icon>'],
    ["p{font-family: Inter}"],
    false,
  );
  expect(resolveAsset.mock.calls).toEqual([
    [{ kind: "id", id: icon }, "components/index.js"],
    [{ kind: "id", id: font }, "tokens/tokens.css"],
  ]);
  expect(tree.get("tokens/tokens.css")).toContain("@font-face");
  expect(tree.get("components/index.js")).toContain("ui/ok");
  expect(tree.get("components/icons.js")).toContain("installIcons");
  doc.destroy();
});

it("loads deferred bytes only when a referenced file is emitted", async () => {
  const load = vi.fn().mockResolvedValue(image.bytes);
  const unused = vi.fn().mockResolvedValue(image.bytes);
  const metadata = { name: image.name, mime: image.mime, sha256: "a".repeat(64) };
  const stage = createAssetExport({
    assets: new Map([
      ["logo", { ...metadata, load }],
      ["other", { ...metadata, load: unused }],
    ]),
  });
  stage.resolveAsset({ kind: "id", id: "logo" }, "pages/example.html");
  expect(load).not.toHaveBeenCalled();
  const tree: FileTree = new Map();
  await stage.finish(tree);
  expect(tree.get("assets/cafe.png")).toEqual(image.bytes);
  expect(unused).not.toHaveBeenCalled();
});
