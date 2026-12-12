import type { IconSet } from "@virta/schema";
import type * as Monaco from "monaco-editor";

/** Match the active attribute before enumerating the project's sets. */
export function iconSuggestions(before: string, sets: readonly IconSet[]) {
  const match = /<virta-icon\b[^<>]*?\sname\s*=\s*(["'])([^"'<>]*)$/i.exec(before);
  const prefix = match?.[2];
  if (prefix === undefined) return null;
  const names = new Set<string>();
  for (const set of sets) {
    const base = `${set.name}/`;
    if (!prefix.startsWith(base) && !base.startsWith(prefix)) continue;
    for (const icon of Object.keys(set.icons)) {
      const name = base + icon;
      if (name.startsWith(prefix)) names.add(name);
    }
  }
  return { prefix, names: [...names].sort() };
}

export function registerIconCompletions(
  monaco: typeof Monaco,
  model: Monaco.editor.ITextModel,
  sets: readonly IconSet[],
) {
  return monaco.languages.registerCompletionItemProvider("html", {
    triggerCharacters: ['"', "'", "/"],
    provideCompletionItems(active, position) {
      if (active !== model) return { suggestions: [] };
      const found = iconSuggestions(
        active.getValueInRange({
          startLineNumber: Math.max(1, position.lineNumber - 4),
          startColumn: 1,
          endLineNumber: position.lineNumber,
          endColumn: position.column,
        }),
        sets,
      );
      if (!found) return { suggestions: [] };
      const start = active.getPositionAt(active.getOffsetAt(position) - found.prefix.length);
      const range = new monaco.Range(
        start.lineNumber,
        start.column,
        position.lineNumber,
        position.column,
      );
      return {
        suggestions: found.names.map((name) => ({
          label: name,
          insertText: name,
          kind: monaco.languages.CompletionItemKind.Value,
          range,
        })),
      };
    },
  });
}
