import type { editor } from "monaco-editor";

/** UI tokens the Monaco theme is generated from (16 · Themes: "Monaco theme from --code-*"). */
export const CODE_THEME_TOKENS = [
  "--code-bg",
  "--code-tag",
  "--code-attr",
  "--code-str",
  "--code-com",
  "--code-kw",
  "--code-num",
  "--code-hl",
  "--text",
  "--faint",
  "--muted",
  "--accent",
  "--accent-soft",
  "--line",
  "--hover",
  "--raised",
  "--danger",
  "--warning",
] as const;

export type CodeThemeToken = (typeof CODE_THEME_TOKENS)[number];
export type CodeTokenValues = Partial<Record<CodeThemeToken, string>>;

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

/** `#abc` → `#aabbcc`; null for anything that is not a hex color (Monaco only takes hex). */
export function normalizeHex(value: string | undefined): string | null {
  const color = value?.trim().toLowerCase() ?? "";
  if (!HEX.test(color)) return null;
  if (color.length !== 4) return color;
  return `#${[...color.slice(1)].map((c) => c + c).join("")}`;
}

/** Reads the token values that apply to `element` (the theme scope). */
export function readCodeTokens(element: Element): CodeTokenValues {
  const style = getComputedStyle(element);
  const values: CodeTokenValues = {};
  for (const token of CODE_THEME_TOKENS) values[token] = style.getPropertyValue(token);
  return values;
}

/** Monaco theme name for the UI theme. */
export const codeThemeName = (theme: "light" | "dark") => `virta-${theme}`;

/**
 * The Monaco theme for one UI theme, built only from UI tokens: syntax colors from `--code-*`,
 * editor chrome from the surface and text tokens. Tokens that are not hex colors are left to the
 * base theme.
 */
export function buildCodeTheme(
  values: CodeTokenValues,
  theme: "light" | "dark",
): editor.IStandaloneThemeData {
  const hex = (token: CodeThemeToken) => normalizeHex(values[token]);
  const rules: editor.ITokenThemeRule[] = [];
  const rule = (scopes: readonly string[], token: CodeThemeToken, fontStyle?: string) => {
    const color = hex(token);
    if (color === null) return;
    for (const scope of scopes) {
      rules.push({ token: scope, foreground: color.slice(1), ...(fontStyle ? { fontStyle } : {}) });
    }
  };
  rule(["", "delimiter", "delimiter.html", "delimiter.css"], "--text");
  rule(["tag", "tag.html", "metatag", "metatag.html", "tag.css", "selector"], "--code-tag");
  rule(["attribute.name", "attribute.name.html", "attribute.name.css"], "--code-attr");
  rule(["attribute.value", "attribute.value.html", "string", "string.js"], "--code-str");
  rule(["comment", "comment.html", "comment.css", "comment.js"], "--code-com");
  rule(["keyword", "keyword.js", "keyword.css", "identifier.css"], "--code-kw");
  rule(
    ["number", "number.css", "attribute.value.number.css", "attribute.value.unit.css"],
    "--code-num",
  );
  rule(["attribute.value.hex.css", "regexp"], "--code-str");

  const colors: Record<string, string> = {};
  const color = (key: string, token: CodeThemeToken, alpha = "") => {
    const value = hex(token);
    if (value !== null && value.length === 7) colors[key] = value + alpha;
    else if (value !== null && alpha === "") colors[key] = value;
  };
  color("editor.background", "--code-bg");
  color("editor.foreground", "--text");
  color("editorLineNumber.foreground", "--faint");
  color("editorLineNumber.activeForeground", "--muted");
  color("editorCursor.foreground", "--accent");
  color("editor.selectionBackground", "--accent-soft");
  color("editor.inactiveSelectionBackground", "--accent-soft", "99");
  color("editor.lineHighlightBackground", "--code-hl", "66");
  color("editor.lineHighlightBorder", "--code-bg");
  color("editorIndentGuide.background1", "--line");
  color("editorIndentGuide.activeBackground1", "--faint");
  color("editorWhitespace.foreground", "--line");
  color("editorGutter.background", "--code-bg");
  color("editorWidget.background", "--raised");
  color("editorWidget.border", "--line");
  color("editorSuggestWidget.background", "--raised");
  color("editorSuggestWidget.border", "--line");
  color("editorSuggestWidget.selectedBackground", "--hover");
  color("editorHoverWidget.background", "--raised");
  color("editorHoverWidget.border", "--line");
  color("editorError.foreground", "--danger");
  color("editorWarning.foreground", "--warning");
  color("focusBorder", "--accent");
  color("scrollbarSlider.background", "--faint", "44");
  color("scrollbarSlider.hoverBackground", "--faint", "77");
  color("scrollbarSlider.activeBackground", "--faint", "99");

  return { base: theme === "dark" ? "vs-dark" : "vs", inherit: true, rules, colors };
}
