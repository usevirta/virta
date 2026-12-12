import { cssName, resolveValue } from "@virta/tokens";
import { shownValue, tokenUnits } from "../../visual/token-binding";
import type { TokenSet, Variable } from "@virta/schema";
import type * as Monaco from "monaco-editor";

/*
 * Token completions of the CSS editor (08 · Tokens in code, M3-08): typing a custom property
 * (`--co`, `var(--co`) suggests the project's variables with their value in the default modes.
 */

/** The custom property being typed before the cursor: `--`, `--co`, `--color-b`; null otherwise. */
export function typedProperty(before: string): string | null {
  return /(?:^|[^\w-])(--[\w-]*)$/.exec(before)?.[1] ?? null;
}

export type TokenSuggestion = {
  /** The custom property, `--color-brand-primary`. */
  property: string;
  /** The variable's name, `color/brand/primary`. */
  name: string;
  /** Its value in the default modes, `#8C78FF`, `16px`; empty when it does not resolve. */
  value: string;
  color: boolean;
};

/**
 * The project variables whose custom property starts with `prefix`, sorted. Only those are
 * resolved; the index and units are computed once per token set (`tokenUnits`).
 */
export function tokenSuggestions(tokens: TokenSet, prefix: string): TokenSuggestion[] {
  const matching: { property: string; variable: Variable }[] = [];
  for (const collection of Object.values(tokens.collections)) {
    for (const variable of Object.values(collection.variables)) {
      const property = cssName(variable);
      if (property.startsWith(prefix)) matching.push({ property, variable });
    }
  }
  if (matching.length === 0) return [];
  const { index } = tokenUnits(tokens);
  return matching
    .map(({ property, variable }) => ({
      property,
      name: variable.name,
      value: shownValue(tokens, variable, resolveValue(index, variable.id)),
      color: variable.type === "color",
    }))
    .sort((a, b) => a.property.localeCompare(b.property));
}

type Languages = Pick<typeof Monaco.languages, "CompletionItemKind">;

/** A Monaco completion provider for CSS reading the token set `getTokens` returns now. */
export function tokenCompletionProvider(
  languages: Languages,
  getTokens: () => TokenSet | null,
): Monaco.languages.CompletionItemProvider {
  return {
    triggerCharacters: ["-"],
    provideCompletionItems(model, position) {
      const tokens = getTokens();
      const before = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
      const typed = typedProperty(before);
      if (!tokens || typed === null) return { suggestions: [] };
      const range = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: position.column - typed.length,
        endColumn: position.column,
      };
      return {
        suggestions: tokenSuggestions(tokens, typed).map((suggestion) => ({
          label: { label: suggestion.property, description: suggestion.value },
          kind: suggestion.color
            ? languages.CompletionItemKind.Color
            : languages.CompletionItemKind.Variable,
          insertText: suggestion.property,
          filterText: suggestion.property,
          detail: suggestion.name,
          // A color item with its value as documentation shows the swatch.
          documentation: suggestion.value,
          range,
        })),
      };
    },
  };
}

let current: TokenSet | null = null;
let registered = false;

/**
 * Keeps the token completions of CSS editors on the token set of the open project; registers the
 * provider once (Monaco providers are global).
 */
export function setTokenCompletions(monaco: typeof Monaco, tokens: TokenSet | null): void {
  current = tokens;
  if (registered) return;
  registered = true;
  monaco.languages.registerCompletionItemProvider(
    "css",
    tokenCompletionProvider(monaco.languages, () => current),
  );
}
