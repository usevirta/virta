import type * as Monaco from "monaco-editor";

/** Lower bound in the sorted worker catalog. Only matching items are materialized. */
export function utilityMatches(names: readonly string[], prefix: string): string[] {
  if (!prefix) return [];
  let lo = 0;
  let hi = names.length;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (names[mid]! < prefix) lo = mid + 1;
    else hi = mid;
  }
  const found: string[] = [];
  for (const name of names.slice(lo, lo + 50)) {
    if (!name.startsWith(prefix)) break;
    found.push(name);
  }
  return found;
}

export function registerTailwind(
  monaco: typeof Monaco,
  target: Monaco.editor.ITextModel,
  names: readonly string[],
) {
  return monaco.languages.registerCompletionItemProvider("html", {
    triggerCharacters: ["-"],
    provideCompletionItems(model, position) {
      if (model !== target) return { suggestions: [] };
      const from = model.getPositionAt(Math.max(0, model.getOffsetAt(position) - 1024));
      const before = model.getValueInRange(
        new monaco.Range(from.lineNumber, from.column, position.lineNumber, position.column),
      );
      const value = /<[\w:-]+(?:\s+[^<>]*?)?\sclass\s*=\s*(?:"([^"]*)|'([^']*))$/i.exec(before);
      const prefix = (value?.[1] ?? value?.[2])?.match(/[^\s:]+$/)?.[0];
      if (!prefix) return { suggestions: [] };
      const range = new monaco.Range(
        position.lineNumber,
        position.column - prefix.length,
        position.lineNumber,
        position.column,
      );
      return {
        suggestions: utilityMatches(names, prefix).map((name) => ({
          label: name,
          insertText: name,
          kind: monaco.languages.CompletionItemKind.Value,
          range,
        })),
      };
    },
  });
}
