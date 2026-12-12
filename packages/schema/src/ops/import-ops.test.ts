import { describe, expect, it } from "vitest";
import { AssetId, ExternalImport, ImportId } from "../index";
import {
  addImport,
  externalComponents,
  pinnedImports,
  readImports,
  removeImport,
  setImportEnabled,
} from "./import-ops";
import { emptyProject } from "./node-test-utils";

const ASSET = AssetId.parse("00000000-0000-4000-8000-000000000001");
const SHA = "a".repeat(64);

describe("import ops", () => {
  it("adds pinned CSS and ESM imports that frames load, and drops what they cannot", () => {
    const project = emptyProject();
    const css = addImport(project, { kind: "css", assetId: ASSET, name: "reset.css", sha256: SHA });
    const esm = addImport(project, {
      kind: "esm",
      assetId: ASSET,
      name: "Shoelace",
      sha256: SHA,
      registers: ["sl-button", "sl-input"],
      origins: ["https://fonts.example.com"],
    });
    expect(readImports(project).map(({ id }) => id)).toEqual([css, esm].sort());
    expect(project.imports.get(css)).toEqual({
      kind: "css",
      assetId: ASSET,
      name: "reset.css",
      sha256: SHA,
    });
    // Not pinned (a peer wrote it without a hash): never loaded.
    project.imports.set(
      ImportId.parse("imp000000009"),
      { kind: "esm", assetId: ASSET, registers: ["x-free"] },
      "user",
    );
    expect(pinnedImports(project).map(({ id }) => id)).toEqual([css, esm].sort());
    expect(pinnedImports(project).find(({ id }) => id === esm)?.origins).toEqual([
      "https://fonts.example.com",
    ]);

    expect(setImportEnabled(project, esm, false)).toBe(true);
    expect(setImportEnabled(project, esm, false)).toBe(false);
    expect(pinnedImports(project).map(({ id }) => id)).toEqual([css]);
    expect(setImportEnabled(project, esm, true)).toBe(true);
    expect(project.imports.get(esm)).not.toHaveProperty("enabled");

    expect(removeImport(project, css)).toBe(true);
    expect(removeImport(project, css)).toBe(false);
    expect(readImports(project).map(({ id }) => id)).toContain(esm);
  });

  it("lists the valid tags of enabled bundles once", () => {
    const project = emptyProject();
    const first = ImportId.parse("imp000000001");
    const second = ImportId.parse("imp000000002");
    project.imports.set(
      first,
      { kind: "esm", assetId: ASSET, name: "Kit", sha256: SHA, registers: ["ext-badge", "Bad"] },
      "user",
    );
    project.imports.set(
      second,
      {
        kind: "esm",
        assetId: ASSET,
        sha256: SHA,
        registers: ["ext-badge", "ext-card", "virta-x"],
      },
      "user",
    );
    expect(externalComponents(project)).toEqual([
      { importId: first, tag: "ext-badge", importName: "Kit" },
      { importId: second, tag: "ext-card", importName: "ext-card" },
    ]);
    setImportEnabled(project, first, false);
    expect(externalComponents(project).map(({ tag }) => tag)).toEqual(["ext-badge", "ext-card"]);
  });

  it("lists no tags of a bundle that frames do not load", () => {
    const project = emptyProject();
    const id = ImportId.parse("imp000000001");
    project.imports.set(
      id,
      { kind: "esm", assetId: ASSET, sha256: SHA, registers: ["ext-badge"] },
      "user",
    );
    expect(externalComponents(project).map(({ tag }) => tag)).toEqual(["ext-badge"]);
    setImportEnabled(project, id, false);
    expect(externalComponents(project)).toEqual([]);
    project.imports.set(id, { kind: "esm", assetId: ASSET, registers: ["ext-badge"] }, "user");
    expect(externalComponents(project)).toEqual([]);
  });

  it("keeps only plain https origins", () => {
    for (const origins of [
      ["https://a.com; script-src *"],
      ["http://plain.example.com"],
      ["https://*.example.com"],
      ["https://cdn.example.com/x"],
      ["https://CDN.example.com"],
      ["https://a.com 'unsafe-eval'"],
    ]) {
      expect(ExternalImport.safeParse({ kind: "css", assetId: ASSET, origins }).success).toBe(
        false,
      );
    }
    expect(
      ExternalImport.safeParse({
        kind: "css",
        assetId: ASSET,
        origins: ["https://fonts.example.com", "https://cdn.example.com:8443"],
      }).success,
    ).toBe(true);
  });
});
