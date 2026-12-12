import { fuzzyScore, FuzzyScoreOptions } from "monaco-editor/base/common/filters";
import { describe, expect, it } from "vitest";
import {
  assetCompletionProvider,
  assetSuggestions,
  MAX_ASSET_SUGGESTIONS,
  typedAssetReference,
  type AssetCompletionSource,
} from "./assets";
import type * as Monaco from "monaco-editor";

const KINDS = { CompletionItemKind: { Reference: 21, File: 20 } } as unknown as Pick<
  typeof Monaco.languages,
  "CompletionItemKind"
>;

const LOGO = "c0c0c0c0-0000-4000-8000-000000000001";
const HERO = "c0c0c0c0-0000-4000-8000-000000000002";
const RATES = "c0c0c0c0-0000-4000-8000-000000000003";
const BAD = "c0c0c0c0-0000-4000-8000-000000000004";

const SOURCE: AssetCompletionSource = {
  assets: [
    { id: LOGO, name: "acme-logo.svg", kind: "image", status: "ready" },
    { id: HERO, name: "hero.png", kind: "image", status: "ready" },
    { id: RATES, name: "shipping-rates.json", kind: "file", status: "pending" },
    { id: BAD, name: "logo-broken.svg", kind: "image", status: "rejected" },
  ],
  aliases: [
    { alias: "logo", assetId: LOGO },
    { alias: "hero", assetId: HERO },
  ],
};

/** Completions at the end of `line`, as Monaco asks for them. */
async function complete(line: string, source: AssetCompletionSource | null = SOURCE) {
  const provider = assetCompletionProvider(KINDS, () => source);
  const model = { getLineContent: () => line } as unknown as Monaco.editor.ITextModel;
  const position = { lineNumber: 1, column: line.length + 1 } as Monaco.Position;
  const result = await provider.provideCompletionItems(
    model,
    position,
    {} as Monaco.languages.CompletionContext,
    {} as Monaco.CancellationToken,
  );
  return result?.suggestions ?? [];
}

describe("asset completions", () => {
  it("reads what follows asset:// before the cursor", () => {
    expect(typedAssetReference('<img src="asset://')).toBe("");
    expect(typedAssetReference("background: url(asset://he")).toBe("he");
    expect(typedAssetReference("fetch('asset://@lo")).toBe("@lo");
    expect(typedAssetReference('<img src="hero.png')).toBeNull();
    expect(typedAssetReference('asset://hero.png" alt="')).toBeNull();
  });

  it("returns aliases and named assets, inserting @alias or the id", async () => {
    const suggestions = await complete('<img src="asset://');
    expect(suggestions.map((item) => item.insertText)).toEqual([
      "@hero",
      "@logo",
      LOGO,
      HERO,
      RATES,
    ]);
    expect(suggestions[1]).toMatchObject({
      label: { label: "@logo", description: "acme-logo.svg" },
      kind: 21,
      filterText: "logo",
      detail: "asset://@logo",
      range: { startColumn: 19, endColumn: 19 },
    });
    expect(suggestions[2]).toMatchObject({
      label: { label: "acme-logo.svg", description: "image" },
      kind: 20,
      insertText: LOGO,
      filterText: "acme-logo.svg",
      detail: `asset://${LOGO}`,
    });
  });

  it("filters by what was typed, replacing it", async () => {
    const suggestions = await complete("url(asset://lo");
    expect(suggestions.map((item) => item.insertText)).toEqual(["@logo", LOGO]);
    expect(suggestions[0]?.range).toMatchObject({ startColumn: 13, endColumn: 15 });
  });

  it("keeps what Monaco's own filter keeps for the typed text", async () => {
    /** The items Monaco shows: their filter text must fuzzy-match the text in their range. */
    const shown = async (line: string) => {
      const typed = typedAssetReference(line) ?? "";
      return (await complete(line))
        .filter(
          (item) =>
            typed === "" ||
            Boolean(
              fuzzyScore(
                typed,
                typed.toLowerCase(),
                0,
                item.filterText ?? "",
                (item.filterText ?? "").toLowerCase(),
                0,
                FuzzyScoreOptions.default,
              ),
            ),
        )
        .map((item) => item.insertText);
    };
    expect(await shown("asset://@lo")).toEqual(["@logo"]);
    expect(await shown("asset://lo")).toEqual(["@logo", LOGO]);
    expect(await shown("asset://he")).toEqual(["@hero", HERO]);
  });

  it("only offers aliases after @", async () => {
    const suggestions = await complete("asset://@h");
    expect(suggestions.map((item) => item.insertText)).toEqual(["@hero"]);
  });

  it("suggests nothing outside a reference or without a project", async () => {
    expect(await complete("color: red")).toEqual([]);
    expect(await complete("asset://", null)).toEqual([]);
    expect(await complete("asset://zzz")).toEqual([]);
  });

  it("never reads the assets outside a reference", async () => {
    let reads = 0;
    const provider = assetCompletionProvider(KINDS, () => {
      reads += 1;
      return SOURCE;
    });
    const model = { getLineContent: () => "color: red" } as unknown as Monaco.editor.ITextModel;
    await provider.provideCompletionItems(
      model,
      { lineNumber: 1, column: 11 } as Monaco.Position,
      {} as Monaco.languages.CompletionContext,
      {} as Monaco.CancellationToken,
    );
    expect(reads).toBe(0);
  });

  it("caps the suggestions of a large library", () => {
    const many: AssetCompletionSource = {
      assets: Array.from({ length: 500 }, (_, index) => ({
        id: `id-${String(index)}`,
        name: `photo-${String(index)}.jpg`,
        kind: "image",
        status: "ready",
      })),
      aliases: [],
    };
    expect(assetSuggestions(many, "photo")).toHaveLength(MAX_ASSET_SUGGESTIONS);
    expect(assetSuggestions(many, "photo-42.")).toHaveLength(1);
  });
});
