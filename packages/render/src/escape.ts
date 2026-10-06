/**
 * Context-specific escaping for text placed into the composed frame document.
 * Every function is pure and works the same in browsers and in Node.
 */

/** Escapes text for an HTML text position (e.g. `<title>` content). */
export function escapeHtmlText(value: string): string {
  return value.replace(/[&<>]/g, (c) => (c === "&" ? "&amp;" : c === "<" ? "&lt;" : "&gt;"));
}

/** Escapes text for a double-quoted HTML attribute value. */
export function escapeHtmlAttribute(value: string): string {
  return value.replace(/[&"<>]/g, (c) =>
    c === "&" ? "&amp;" : c === '"' ? "&quot;" : c === "<" ? "&lt;" : "&gt;",
  );
}

/**
 * Replaces a `<` that would start a dangerous sequence with `replacement`. When the `<` is itself
 * escaped by an odd run of backslashes (`\<`, which both JS and CSS read as a plain `<`), that
 * escaping backslash is dropped so the replacement escape is not turned into literal text.
 */
function replaceLessThan(source: string, pattern: RegExp, replacement: string): string {
  return source.replace(pattern, (_match, backslashes: string) => {
    const kept = backslashes.length % 2 === 1 ? backslashes.slice(1) : backslashes;
    return kept + replacement;
  });
}

const SCRIPT_BREAKOUT = /(\\*)<(?=\/script|!--)/gi;
const STYLE_BREAKOUT = /(\\*)<(?=\/style)/gi;

/**
 * Makes JavaScript safe to place inside a `<script>` element.
 *
 * Script data ends at `</script` (any case), and `<!--` followed by `<script` switches the HTML
 * tokenizer into the "double escaped" state where our own `</script>` would no longer close the
 * element. Both are neutralized by writing their `<` as `\x3C`. That escape is read as `<` in
 * string literals, cooked template literals and regular expressions (with or without the `u`
 * flag), and only changes comment text, so program semantics are kept. The forms that cannot
 * occur in valid code anyway (`a </script/` or `a <!--b` as operators in code position) and the
 * raw value of tagged templates (`String.raw`) see the escape instead of `<`.
 */
export function escapeScriptContent(js: string): string {
  return replaceLessThan(js, SCRIPT_BREAKOUT, "\\x3C");
}

/**
 * Makes CSS safe to place inside a `<style>` element: `</style` (any case) is the only sequence
 * that ends raw text there. Its `<` becomes the CSS escape `\3c`, read as `<` in strings, URLs
 * and identifiers; in comments only the comment text changes. The next character is always `/`,
 * so the hex escape needs no terminating space.
 */
export function escapeStyleContent(css: string): string {
  return replaceLessThan(css, STYLE_BREAKOUT, "\\3c");
}

/** Serializes a value as a double-quoted CSS string, also safe inside `<style>` and attributes. */
export function cssString(value: string): string {
  return `"${value.replace(/[\\"\n\r\f<]/g, (c) => {
    if (c === "\\" || c === '"') return `\\${c}`;
    if (c === "<") return "\\3c ";
    return c === "\n" ? "\\a " : c === "\r" ? "\\d " : "\\c ";
  })}"`;
}
