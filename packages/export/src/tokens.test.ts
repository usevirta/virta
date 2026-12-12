import { createProjectDoc, projectDoc, ImportId } from "@virta/schema";
import { editFontFace } from "@virta/schema/ops";
import { createCollection, createVariable } from "@virta/tokens";
import { expect, it, vi } from "vitest";
import * as Y from "yjs";
import { runExport } from "./pipeline";

function fixture(active: boolean) {
  const root = createProjectDoc(
    {
      libraryPrefix: "shop",
      settings: {
        breakpoints: [{ id: "desktop", name: "Desktop", width: 1440 }],
        defaultBreakpointId: "desktop",
        visualEditor: { writeTailwind: false },
      },
    },
    "system",
  );
  const project = projectDoc(root);
  const { collectionId, modeId } = createCollection(project, { name: "Brand" }, "system");
  createVariable(
    project,
    collectionId,
    { name: "color/apple", type: "color", values: { [modeId]: "#00ff00" } },
    "system",
  );
  createVariable(
    project,
    collectionId,
    { name: "heading", type: "string", scopes: ["font-family"], values: { [modeId]: "Tide" } },
    "system",
  );
  editFontFace(project, "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "Tide", { weight: 700 }, "system");
  if (active)
    project.imports.set(
      ImportId.parse("imp000000001"),
      { kind: "tailwind", version: "4.3.5", css: "@theme { --color-apple: green; }" },
      "system",
    );
  const state = Y.encodeStateAsUpdate(root);
  root.destroy();
  return {
    root: { state, docId: "ad950fa6-f226-43c6-a9bf-593f97521a71" },
    sources: new Map<string, Uint8Array>(),
    resolveAsset: () => "../assets/tide.woff2",
  };
}

it("exports DTCG, variables and resolved font faces without activating Tailwind", async () => {
  const compile = vi.fn(() => Promise.resolve(""));
  const { tree } = await runExport(fixture(false), {}, compile);
  expect(tree.get("tokens/tokens.css")).toContain("--color-apple: #00ff00");
  expect(tree.get("tokens/tokens.css")).toContain(
    '@font-face { font-family: "Tide"; src: url("../assets/tide.woff2"); font-weight: 700',
  );
  expect(JSON.parse(String(tree.get("tokens/tokens.json")))).toMatchObject({
    Brand: { color: { apple: { $type: "color" } } },
  });
  expect(tree.has("tokens/tailwind.theme.css")).toBe(false);
  expect(tree.has("styles/tailwind.css")).toBe(false);
  expect(compile).not.toHaveBeenCalled();
  await expect(runExport({ ...fixture(false), resolveAsset: undefined })).rejects.toThrow(
    "resolveAsset failed",
  );
});

it("emits the theme separately and compiles the saved import only when active", async () => {
  const compile = vi.fn(() => Promise.resolve("body {}"));
  const input = fixture(true);
  await expect(runExport(input)).rejects.toThrow("requires a compiler");
  const { tree } = await runExport(input, {}, compile);
  expect(tree.get("tokens/tailwind.theme.css")).toContain("--color-apple");
  expect(compile).toHaveBeenCalledWith("@theme { --color-apple: green; }", []);
  expect(tree.get("styles/tailwind.css")).toBe("body {}");
});
