import type * as Monaco from "monaco-editor";

/*
 * Asset completions of the code editor (09 · References, M4-12): typing `asset://` in HTML, CSS
 * or JS suggests the project's aliases (inserting `@alias`) and its assets by name (inserting the
 * id), so a reference is never typed by hand.
 */

/** What the completions read: the project's assets and aliases as listed now. */
export type AssetCompletionSource = {
  assets: readonly { id: string; name: string; kind: string; status: string }[];
  aliases: readonly { alias: string; assetId: string }[];
};

/** Suggestions past this many are left out: typing more narrows them. */
export const MAX_ASSET_SUGGESTIONS = 100;

/** What follows `asset://` before the cursor: ``, `he`, `@lo`; null outside a reference. */
export function typedAssetReference(before: string): string | null {
  return /asset:\/\/(@?[\w.-]*)$/.exec(before)?.[1] ?? null;
}

export type AssetSuggestion =
  | { kind: "alias"; insert: string; alias: string; assetId: string; assetName: string | null }
  | { kind: "asset"; insert: string; name: string; assetId: string; assetKind: string };

/**
 * The aliases and assets matching what was typed after `asset://`, aliases first. `@lo` matches
 * aliases starting with `lo`; `lo` matches aliases and asset names starting with it, or names
 * with a word starting with it (`logo` finds `acme-logo.svg`). Matching runs first and on plain
 * strings: suggestions are only built for what matches. Refused uploads are never suggested.
 */
export function assetSuggestions(source: AssetCompletionSource, typed: string): AssetSuggestion[] {
  const aliasOnly = typed.startsWith("@");
  const needle = (aliasOnly ? typed.slice(1) : typed).toLowerCase();
  const named = (name: string) => {
    const lower = name.toLowerCase();
    return (
      lower.startsWith(needle) ||
      lower.split(/[^a-z0-9]+/).some((word) => word !== "" && word.startsWith(needle))
    );
  };
  const aliases = source.aliases.filter(({ alias }) => alias.toLowerCase().startsWith(needle));
  const assets = aliasOnly
    ? []
    : source.assets.filter((asset) => asset.status !== "rejected" && named(asset.name));
  if (aliases.length === 0 && assets.length === 0) return [];

  const names = new Map(source.assets.map((asset) => [asset.id, asset.name]));
  const suggestions: AssetSuggestion[] = [
    ...[...aliases]
      .sort((a, b) => a.alias.localeCompare(b.alias))
      .map(({ alias, assetId }): AssetSuggestion => ({
        kind: "alias",
        insert: `@${alias}`,
        alias,
        assetId,
        assetName: names.get(assetId) ?? null,
      })),
    ...[...assets]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((asset): AssetSuggestion => ({
        kind: "asset",
        insert: asset.id,
        name: asset.name,
        assetId: asset.id,
        assetKind: asset.kind,
      })),
  ];
  return suggestions.slice(0, MAX_ASSET_SUGGESTIONS);
}

type Languages = Pick<typeof Monaco.languages, "CompletionItemKind">;

/** A Monaco completion provider reading the assets `getSource` returns now. */
export function assetCompletionProvider(
  languages: Languages,
  getSource: () => AssetCompletionSource | null,
): Monaco.languages.CompletionItemProvider {
  return {
    triggerCharacters: ["/", "@"],
    provideCompletionItems(model, position) {
      const before = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
      const typed = typedAssetReference(before);
      const source = typed === null ? null : getSource();
      if (typed === null || !source) return { suggestions: [] };
      const range = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: position.column - typed.length,
        endColumn: position.column,
      };
      return {
        suggestions: assetSuggestions(source, typed).map((suggestion, index) =>
          suggestion.kind === "alias"
            ? {
                label: { label: suggestion.insert, description: suggestion.assetName ?? "" },
                kind: languages.CompletionItemKind.Reference,
                insertText: suggestion.insert,
                // Monaco matches the typed text against it: `@lo` and `lo` both find `@logo`.
                filterText: typed.startsWith("@") ? suggestion.insert : suggestion.alias,
                detail: `asset://${suggestion.insert}`,
                sortText: String(index).padStart(4, "0"),
                range,
              }
            : {
                label: { label: suggestion.name, description: suggestion.assetKind },
                kind: languages.CompletionItemKind.File,
                insertText: suggestion.insert,
                // Typed text is matched against the name, the id is inserted.
                filterText: suggestion.name,
                detail: `asset://${suggestion.insert}`,
                sortText: String(index).padStart(4, "0"),
                range,
              },
        ),
      };
    },
  };
}

let current: (() => AssetCompletionSource | null) | null = null;
let registered = false;

/**
 * Keeps the asset completions of the code editors on the open project's assets (`read` returns
 * them as listed now, null without a project); registers the provider once (Monaco providers are
 * global).
 */
export function setAssetCompletions(
  monaco: typeof Monaco,
  read: (() => AssetCompletionSource | null) | null,
): void {
  current = read;
  if (registered) return;
  registered = true;
  monaco.languages.registerCompletionItemProvider(
    ["html", "css", "javascript"],
    assetCompletionProvider(monaco.languages, () => current?.() ?? null),
  );
}
