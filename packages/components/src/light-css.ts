/** Marks the `<style>` holding a light DOM component's CSS; the value is the tag. */
export const COMPONENT_STYLE_ATTRIBUTE = "data-virta-component";

function isIdentChar(char: string | undefined): boolean {
  return char !== undefined && /[A-Za-z0-9_\-\u0080-￿]/.test(char);
}

/** Index just after a quoted string starting at `start` (or the end of the line/input). */
function skipString(css: string, start: number): number {
  const quote = css[start];
  let i = start + 1;
  while (i < css.length) {
    const char = css[i];
    if (char === "\\") i += 2;
    else if (char === quote || char === "\n") return i + 1;
    else i++;
  }
  return css.length;
}

function skipComment(css: string, start: number): number {
  const end = css.indexOf("*/", start + 2);
  return end === -1 ? css.length : end + 2;
}

/** Index of the `)` closing the `(` at `open`, or -1. */
function closingParen(css: string, open: number): number {
  let depth = 0;
  let i = open;
  while (i < css.length) {
    const char = css[i];
    if (char === "\\") {
      i += 2;
      continue;
    }
    if (char === '"' || char === "'") {
      i = skipString(css, i);
      continue;
    }
    if (char === "/" && css[i + 1] === "*") {
      i = skipComment(css, i);
      continue;
    }
    if (char === "(") depth++;
    else if (char === ")" && --depth === 0) return i;
    i++;
  }
  return -1;
}

/**
 * CSS of a light DOM component: `:host` selectors are rewritten to the tag (`:host` → `tag`,
 * `:host(sel)` → `tag:is(sel)`), so variant rules written either as `:host([size=lg])` or as
 * `v-button[size=lg]` work, and a component can switch encapsulation without rewriting its CSS.
 * Strings, comments and escapes are left untouched; `:host-context()` has no light equivalent.
 */
export function lightComponentCss(tag: string, css: string): string {
  let out = "";
  let i = 0;
  while (i < css.length) {
    const char = css[i];
    if (char === "\\") {
      out += css.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (char === '"' || char === "'") {
      const end = skipString(css, i);
      out += css.slice(i, end);
      i = end;
      continue;
    }
    if (char === "/" && css[i + 1] === "*") {
      const end = skipComment(css, i);
      out += css.slice(i, end);
      i = end;
      continue;
    }
    if (char === ":" && css.slice(i, i + 5).toLowerCase() === ":host" && !isIdentChar(css[i + 5])) {
      if (css[i + 5] === "(") {
        const close = closingParen(css, i + 5);
        if (close !== -1) {
          out += `${tag}:is(${css.slice(i + 6, close)})`;
          i = close + 1;
          continue;
        }
      }
      out += tag;
      i += 5;
      continue;
    }
    out += char;
    i++;
  }
  return out;
}
