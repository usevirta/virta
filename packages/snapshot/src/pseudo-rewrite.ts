/**
 * CSS side of `forceState` (05 · Actions): user-action pseudo-classes cannot be set from script,
 * so every accessible rule that uses one is copied with the pseudo-class replaced by a class
 * (`:hover` → `.virta-force-hover`), and `forceState` puts that class on the elements.
 */

/** The pseudo-classes rewritten to classes: the forceable ones and `:focus-within`, which follows. */
export const PSEUDO_STATES = ["hover", "focus", "active", "focus-visible", "focus-within"] as const;
export type PseudoState = (typeof PSEUDO_STATES)[number];

/** The class standing for a pseudo-class in the rewritten rules. */
export function forceClass(state: PseudoState): string {
  return `virta-force-${state}`;
}

// Longer names first, and never a prefix of a longer name (`:focus` in `:focus-within`).
const PSEUDO = /:(hover|focus-visible|focus-within|focus|active)(?![\w-])/iy;
const FUNCTION = /::?([\w-]+)\(/y;
/** Functional pseudo-classes taking a selector list, where one argument matching is enough. */
const LISTS = new Set(["is", "where", "has"]);

/** Index just past the token at `i`: an escape, a string or any other character. */
function tokenEnd(text: string, i: number): number {
  const char = text[i];
  if (char === "\\") return i + 2;
  if (char !== '"' && char !== "'") return i + 1;
  let j = i + 1;
  while (j < text.length && text[j] !== char) j += text[j] === "\\" ? 2 : 1;
  return Math.min(j + 1, text.length);
}

/** Index of the `)` closing the parenthesis opened before `start`. */
function closing(text: string, start: number): number {
  let depth = 1;
  let i = start;
  for (; i < text.length; i = tokenEnd(text, i)) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) break;
  }
  return i;
}

/** The selectors of a list, split at its top-level commas. */
function splitList(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < text.length; i = tokenEnd(text, i)) {
    const char = text[i];
    if (char === "(" || char === "[") depth++;
    else if (char === ")" || char === "]") depth--;
    else if (char === "," && depth === 0) {
      parts.push(text.slice(from, i).trim());
      from = i + 1;
    }
  }
  parts.push(text.slice(from).trim());
  return parts.filter(Boolean);
}

interface Rewrite {
  text: string;
  /** A state pseudo-class was replaced where it must match. */
  forced: boolean;
  /** A state pseudo-class sits inside `:not()`. */
  negated: boolean;
}

/**
 * Rewrites one selector. In `:is()`, `:where()` and `:has()` the arguments without a state
 * pseudo-class become `arg:not(*)`, which never matches but keeps the specificity of the list,
 * so the copy matches only through the forced state.
 */
function rewrite(text: string, negated = false): Rewrite {
  const result: Rewrite = { text: "", forced: false, negated: false };
  let i = 0;
  while (i < text.length) {
    PSEUDO.lastIndex = FUNCTION.lastIndex = i;
    const state = text[i] === ":" && text[i + 1] !== ":" ? PSEUDO.exec(text) : null;
    const call = state ? null : FUNCTION.exec(text);
    if (state) {
      result.text += `.${forceClass(state[1]!.toLowerCase() as PseudoState)}`;
      result[negated ? "negated" : "forced"] = true;
      i += state[0].length;
    } else if (call) {
      const name = call[1]!.toLowerCase();
      const open = i + call[0].length;
      const close = closing(text, open);
      const inner = text.slice(open, close);
      let args: string;
      if (LISTS.has(name) && !call[0].startsWith("::")) {
        const parts = splitList(inner).map((part) => rewrite(part, negated));
        const anyForced = parts.some((part) => part.forced);
        args = parts
          .map((part) => (anyForced && !part.forced ? `${part.text}:not(*)` : part.text))
          .join(", ");
        result.forced ||= anyForced;
        result.negated ||= parts.some((part) => part.negated);
      } else {
        const part = rewrite(inner, negated || name === "not");
        args = part.text;
        result.forced ||= part.forced;
        result.negated ||= part.negated;
      }
      result.text += `${call[0]}${args})`;
      i = close + 1;
    } else {
      const end = tokenEnd(text, i);
      result.text += text.slice(i, end);
      i = end;
    }
  }
  return result;
}

/**
 * The copy of a selector list for the forced states: the selectors using a state pseudo-class,
 * each replaced by its class, or null when there are none. With `keepPlain` (below a rewritten
 * parent rule, whose state applies to them) the selectors without one are kept as they are. Escaped characters
 * (`.hover\\:underline`) and strings (`[title=":hover"]`) are left alone.
 *
 * Selectors with a state pseudo-class inside `:not()` are never copied: forcing the state should
 * stop the original rule from matching, which a copy cannot do, and a copy would match every
 * element not forced. `.menu:not(:hover) .sub { display: none }` therefore keeps applying to a
 * forced `.menu`.
 */
export function rewriteSelector(selector: string, keepPlain = false): string | null {
  const kept = splitList(selector)
    .map((part) => rewrite(part))
    .filter((part) => !part.negated && (part.forced || keepPlain));
  return kept.length > 0 ? kept.map((part) => part.text).join(", ") : null;
}

// `CSSRule.type` values: the realm-independent way to tell rules apart.
const STYLE_RULE = 1;
const IMPORT_RULE = 3;
const MEDIA_RULE = 4;
const SUPPORTS_RULE = 12;
/** Rules without a legacy type: `@layer` blocks, `@container`, `@scope`, `@starting-style`. */
const UNTYPED_RULE = 0;

type Root = Document | ShadowRoot;

function wrap(preludes: readonly string[], rule: string): string {
  return preludes.reduceRight((inner, prelude) => `${prelude} { ${inner} }`, rule);
}

function rulesOf(sheet: CSSStyleSheet): CSSRuleList | null {
  try {
    return sheet.cssRules;
  } catch {
    // Cross-origin sheets cannot be read.
    return null;
  }
}

/**
 * Appends to `out` the rewritten copies of the rules, each inside the at-rules and parent style
 * rules (CSS nesting) it was in. Below a rewritten parent every nested rule is copied, since the
 * pseudo-class of the parent applies to it as well.
 */
function collect(
  rules: CSSRuleList,
  preludes: readonly string[],
  parentRewritten: boolean,
  out: string[],
): void {
  for (const rule of Array.from(rules)) {
    if (rule.type === STYLE_RULE) {
      const style = rule as CSSStyleRule;
      const rewritten = rewriteSelector(style.selectorText, parentRewritten);
      const selector = rewritten ?? style.selectorText;
      const copied = rewritten !== null;
      if (copied && style.style.length > 0)
        out.push(wrap(preludes, `${selector} { ${style.style.cssText} }`));
      if (style.cssRules.length > 0) collect(style.cssRules, [...preludes, selector], copied, out);
    } else if (rule.type === IMPORT_RULE) {
      const { styleSheet, media, layerName, supportsText } = rule as CSSImportRule;
      const nested = styleSheet && rulesOf(styleSheet);
      const context = [
        supportsText && `@supports ${supportsText}`,
        media.mediaText && `@media ${media.mediaText}`,
        layerName && `@layer ${layerName}`,
      ].filter((prelude): prelude is string => Boolean(prelude));
      // An anonymous layer (`layer`) cannot be named again: its rules are not copied.
      if (nested && layerName !== "") collect(nested, [...preludes, ...context], false, out);
    } else if (rule.type === UNTYPED_RULE && !("cssRules" in rule) && "style" in rule) {
      // Declarations nested in a style rule after a nested rule, or inside a nested at-rule.
      const { style } = rule as CSSRule & { style: CSSStyleDeclaration };
      if (parentRewritten && style.length > 0) out.push(wrap(preludes, style.cssText));
    } else if (
      (rule.type === MEDIA_RULE || rule.type === SUPPORTS_RULE || rule.type === UNTYPED_RULE) &&
      "cssRules" in rule
    ) {
      const group = rule as CSSGroupingRule;
      const prelude = group.cssText.slice(0, group.cssText.indexOf("{")).trim();
      // An anonymous `@layer` block copied would be a new layer, after every other one.
      if (prelude && prelude !== "@layer")
        collect(group.cssRules, [...preludes, prelude], parentRewritten, out);
    }
  }
}

/** The document and every open shadow root inside it, shadow roots of shadow roots included. */
function rootsOf(doc: Document): Root[] {
  const roots: Root[] = [doc];
  for (let i = 0; i < roots.length; i++) {
    for (const element of Array.from(roots[i]!.querySelectorAll("*")))
      if (element.shadowRoot) roots.push(element.shadowRoot);
  }
  return roots;
}

/** The injected sheet of each root, last in its cascade. */
const injected = new WeakMap<Root, CSSStyleSheet>();
/** Documents whose rules were rewritten, so a sheet change rewrites them again. */
const rewrittenDocs = new WeakSet<Document>();

function rewriteRoot(root: Root, view: Window & typeof globalThis): void {
  const own = injected.get(root);
  const out: string[] = [];
  for (const sheet of [...Array.from(root.styleSheets), ...root.adoptedStyleSheets]) {
    if (sheet === own || sheet.disabled) continue;
    const rules = rulesOf(sheet);
    const media = sheet.media.mediaText;
    if (rules) collect(rules, media ? [`@media ${media}`] : [], false, out);
  }
  if (out.length === 0 && !own) return;
  let sheet = own;
  if (!sheet) {
    // Constructed in the root's realm, as `adoptedStyleSheets` requires.
    sheet = new view.CSSStyleSheet();
    injected.set(root, sheet);
  }
  // Rules the parser rejects, such as a class after `::part()`, are dropped one by one.
  sheet.replaceSync(out.join("\n"));
  if (!root.adoptedStyleSheets.includes(sheet))
    root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
}

/**
 * Copies every readable rule of the document and its open shadow roots that uses `:hover`,
 * `:focus`, `:active`, `:focus-visible` or `:focus-within` into an adopted sheet of the same
 * root, with the pseudo-classes replaced by their `forceClass` (see `rewriteSelector` for
 * `:not()`, `:is()`, `:where()` and `:has()`). Rules inside `@media`, `@supports`, `@layer`,
 * `@container`, imports (media, `supports()`, `layer()`) and nested rules keep their context;
 * those of anonymous layers are not copied, since a copy would form a new layer. The sheet comes last
 * in the cascade of its root: a copy beats an earlier rule of the same specificity as the
 * original state would, but also a later one, which the original would not. Calling it again
 * replaces the copies. Closed shadow roots and cross-origin sheets are out of reach.
 */
export function rewritePseudoRules(doc: Document): void {
  const view = doc.defaultView;
  if (!view) return;
  rewrittenDocs.add(doc);
  for (const root of rootsOf(doc)) rewriteRoot(root, view);
}

/** Rewrites the rules again after the page's sheets changed, if they were rewritten before. */
export function refreshPseudoRules(doc: Document): void {
  if (rewrittenDocs.has(doc)) rewritePseudoRules(doc);
}
