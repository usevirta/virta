/** Monaco's completion filter (no typings are published for its internals). */
declare module "monaco-editor/base/common/filters" {
  export const FuzzyScoreOptions: { default: unknown };
  export function fuzzyScore(
    pattern: string,
    patternLow: string,
    patternStart: number,
    word: string,
    wordLow: string,
    wordStart: number,
    options?: unknown,
  ): unknown;
}
