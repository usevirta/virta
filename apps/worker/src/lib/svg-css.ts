import * as csstree from "css-tree";

/**
 * CSS handling for SVG sanitization. CSS is parsed with css-tree and only validated nodes are
 * serialized again. Values may only use plain (unescaped) functions from an allowlist, and
 * `url()` only as a validated `Url` node pointing at a fragment or an inline raster image.
 * Stylesheets never reach the output: their rules are localized into the `style` attribute of
 * the elements they match (see `localizeStyles`), so an inlined icon cannot restyle its page.
 */

/** Inline raster images are self-contained and cannot run code. */
const SAFE_DATA_IMAGE = /^data:image\/(png|jpeg|gif|webp|avif)[;,]/i;

/** Functions a value may call (names compared lowercase, never escaped). */
const CSS_FUNCTIONS = new Set([
  "rgb",
  "rgba",
  "hsl",
  "hsla",
  "hwb",
  "lab",
  "lch",
  "oklab",
  "oklch",
  "color",
  "color-mix",
  "var",
  "calc",
  "min",
  "max",
  "clamp",
  "translate",
  "translatex",
  "translatey",
  "rotate",
  "scale",
  "scalex",
  "scaley",
  "matrix",
  "skewx",
  "skewy",
  "cubic-bezier",
  "steps",
]);

/** Value node types a declaration may contain. */
const VALUE_NODES = new Set([
  "Value",
  "Identifier",
  "Number",
  "Dimension",
  "Percentage",
  "Hash",
  "String",
  "Url",
  "Function",
  "Operator",
  "Parentheses",
]);

const PROPERTY_NAME = /^(--[a-zA-Z0-9_-]+|-?[a-zA-Z][a-zA-Z0-9-]*)$/;
const FORBIDDEN_PROPERTIES = new Set(["behavior", "-moz-binding"]);

/** Bounds the selector matching work of one document. */
const MAX_MATCH_STEPS = 2_000_000;

export class CssBudgetError extends Error {
  constructor() {
    super("Stylesheet too complex");
    this.name = "CssBudgetError";
  }
}

export function isSafeUrl(url: string, allowDataImage: boolean): boolean {
  const value = url.trim();
  return value.startsWith("#") || (allowDataImage && SAFE_DATA_IMAGE.test(value));
}

/** Whether a parsed value only holds allowlisted nodes, functions and URLs. */
function isSafeValue(node: csstree.CssNode): boolean {
  let safe = true;
  csstree.walk(node, (child) => {
    if (!VALUE_NODES.has(child.type)) safe = false;
    else if (child.type === "Url") safe &&= isSafeUrl(child.value, true);
    else if (child.type === "Function") {
      safe &&= !child.name.includes("\\") && CSS_FUNCTIONS.has(child.name.toLowerCase());
    } else if (child.type === "Identifier") safe &&= !child.name.includes("\\");
  });
  return safe;
}

function parse(text: string, context: string): csstree.CssNode | undefined {
  let failed = false;
  try {
    const ast = csstree.parse(text, {
      context,
      parseCustomProperty: true,
      onParseError: () => {
        failed = true;
      },
    });
    return failed ? undefined : ast;
  } catch {
    return undefined;
  }
}

/** A CSS value re-serialized from its validated nodes, or undefined when unsafe or invalid. */
export function sanitizeCssValue(text: string): string | undefined {
  const ast = parse(text, "value");
  return ast && isSafeValue(ast) ? csstree.generate(ast) : undefined;
}

export type CssDeclaration = { property: string; value: string; important: boolean };

function safeDeclaration(node: csstree.CssNode): CssDeclaration | undefined {
  if (node.type !== "Declaration") return undefined;
  const property = node.property;
  if (!PROPERTY_NAME.test(property) || FORBIDDEN_PROPERTIES.has(property.toLowerCase())) {
    return undefined;
  }
  if (node.value.type === "Raw" || !isSafeValue(node.value)) return undefined;
  return { property, value: csstree.generate(node.value), important: node.important !== false };
}

/** The safe declarations of a `style` attribute, and whether any was dropped. */
export function parseStyleAttribute(text: string): {
  declarations: CssDeclaration[];
  dropped: boolean;
} {
  let ast: csstree.CssNode;
  try {
    ast = csstree.parse(text, {
      context: "declarationList",
      parseCustomProperty: true,
      onParseError: () => undefined,
    });
  } catch {
    return { declarations: [], dropped: true };
  }
  if (ast.type !== "DeclarationList") return { declarations: [], dropped: true };
  const declarations: CssDeclaration[] = [];
  let dropped = false;
  ast.children.forEach((child) => {
    const declaration = safeDeclaration(child);
    if (declaration) declarations.push(declaration);
    else dropped = true;
  });
  return { declarations, dropped };
}

export function serializeDeclarations(declarations: CssDeclaration[]): string {
  return declarations
    .map((d) => `${d.property}:${d.value}${d.important ? "!important" : ""}`)
    .join(";");
}

/** Whether a media query list applies on a screen without evaluating features. */
export function mediaApplies(text: string | undefined): boolean {
  if (text === undefined || text.trim() === "") return true;
  const ast = parse(text, "mediaQueryList");
  return ast !== undefined && mediaListApplies(ast);
}

function mediaListApplies(node: csstree.CssNode): boolean {
  let applies = false;
  csstree.walk(node, (child) => {
    if (child.type !== "MediaQuery") return;
    const type = child.mediaType?.toLowerCase();
    if (
      (child.modifier === null || child.modifier === "only") &&
      (type === "all" || type === "screen") &&
      !child.condition
    ) {
      applies = true;
    }
  });
  return applies;
}

/** The tree the stylesheets are matched against (the sanitized document). */
export type StyledElement = {
  name: string;
  attributes: Map<string, string>;
  parent: StyledElement | undefined;
  /** Child elements, in document order. */
  elements: StyledElement[];
};

type Compound = {
  type?: string;
  ids: string[];
  classes: string[];
  attributes: { name: string; matcher: string | null; value: string | null }[];
};
type CompiledSelector = {
  compounds: Compound[];
  /** `combinators[i]` joins `compounds[i - 1]` and `compounds[i]`. */
  combinators: string[];
  specificity: [number, number, number];
};

const NAME = /^[a-zA-Z_][a-zA-Z0-9_-]*$|^-[a-zA-Z_][a-zA-Z0-9_-]*$/;

/** Static selectors only: type, `*`, id, class, attribute and the four combinators. */
function compileSelector(selector: csstree.CssNode): CompiledSelector | undefined {
  if (selector.type !== "Selector") return undefined;
  const compounds: Compound[] = [{ ids: [], classes: [], attributes: [] }];
  const combinators: string[] = [""];
  const specificity: [number, number, number] = [0, 0, 0];
  let ok = true;
  selector.children.forEach((node) => {
    const current = compounds[compounds.length - 1];
    if (!ok || !current) return;
    switch (node.type) {
      case "TypeSelector":
        if (node.name !== "*" && !NAME.test(node.name)) ok = false;
        else if (node.name !== "*") {
          current.type = node.name;
          specificity[2] += 1;
        }
        return;
      case "IdSelector":
        if (!NAME.test(node.name)) ok = false;
        current.ids.push(node.name);
        specificity[0] += 1;
        return;
      case "ClassSelector":
        if (!NAME.test(node.name)) ok = false;
        current.classes.push(node.name);
        specificity[1] += 1;
        return;
      case "AttributeSelector": {
        const value =
          node.value === null
            ? null
            : node.value.type === "String"
              ? node.value.value
              : node.value.name;
        if (!NAME.test(node.name.name) || node.flags || value?.includes("\\")) ok = false;
        current.attributes.push({ name: node.name.name, matcher: node.matcher, value });
        specificity[1] += 1;
        return;
      }
      case "Combinator":
        compounds.push({ ids: [], classes: [], attributes: [] });
        combinators.push(node.name);
        return;
      default:
        // Pseudo-classes and pseudo-elements depend on state or create boxes: not localizable.
        ok = false;
    }
  });
  if (!ok || combinators.some((c, i) => i > 0 && ![" ", ">", "+", "~"].includes(c))) {
    return undefined;
  }
  return { compounds, combinators, specificity };
}

function attributeMatches(
  actual: string | undefined,
  matcher: string | null,
  expected: string | null,
): boolean {
  if (actual === undefined) return false;
  if (matcher === null || expected === null) return true;
  switch (matcher) {
    case "=":
      return actual === expected;
    case "~=":
      return actual.split(/\s+/).includes(expected);
    case "|=":
      return actual === expected || actual.startsWith(`${expected}-`);
    case "^=":
      return expected !== "" && actual.startsWith(expected);
    case "$=":
      return expected !== "" && actual.endsWith(expected);
    case "*=":
      return expected !== "" && actual.includes(expected);
    default:
      return false;
  }
}

function compoundMatches(element: StyledElement, compound: Compound): boolean {
  if (compound.type !== undefined && compound.type !== element.name) return false;
  const id = element.attributes.get("id");
  if (compound.ids.some((value) => value !== id)) return false;
  const classes = (element.attributes.get("class") ?? "").split(/\s+/);
  if (compound.classes.some((value) => !classes.includes(value))) return false;
  return compound.attributes.every((a) =>
    attributeMatches(element.attributes.get(a.name), a.matcher, a.value),
  );
}

function previousSiblings(element: StyledElement): StyledElement[] {
  const siblings = element.parent?.elements ?? [];
  return siblings.slice(0, siblings.indexOf(element)).reverse();
}

class Matcher {
  private steps = 0;

  matches(element: StyledElement, selector: CompiledSelector, index: number): boolean {
    this.steps += 1;
    if (this.steps > MAX_MATCH_STEPS) throw new CssBudgetError();
    const compound = selector.compounds[index];
    if (!compound || !compoundMatches(element, compound)) return false;
    if (index === 0) return true;
    switch (selector.combinators[index]) {
      case ">":
        return element.parent !== undefined && this.matches(element.parent, selector, index - 1);
      case " ":
        for (let a = element.parent; a; a = a.parent) {
          if (this.matches(a, selector, index - 1)) return true;
        }
        return false;
      case "+": {
        const [previous] = previousSiblings(element);
        return previous !== undefined && this.matches(previous, selector, index - 1);
      }
      default:
        return previousSiblings(element).some((s) => this.matches(s, selector, index - 1));
    }
  }
}

export type Stylesheet = { css: string; media: string | undefined; type: string | undefined };

type Candidate = CssDeclaration & {
  important: boolean;
  inline: boolean;
  specificity: [number, number, number];
  order: number;
};

function outranks(a: Candidate, b: Candidate): boolean {
  const ka = [+a.important, +a.inline, ...a.specificity, a.order];
  const kb = [+b.important, +b.inline, ...b.specificity, b.order];
  for (let i = 0; i < ka.length; i++) {
    if (ka[i] !== kb[i]) return (ka[i] ?? 0) > (kb[i] ?? 0);
  }
  return false;
}

/**
 * Applies the stylesheets to the tree: every static rule that applies on screen is written into
 * the `style` attribute of the elements it matches, following the cascade (importance, inline
 * style over stylesheets, specificity, source order). Rules that cannot be localized
 * (pseudo-classes and elements, conditional `@media`, `@keyframes`, `@font-face`, ...) and unsafe
 * declarations are dropped. Returns labels of what was dropped.
 */
export function localizeStyles(elements: StyledElement[], sheets: Stylesheet[]): string[] {
  const dropped: string[] = [];
  const candidates = new Map<StyledElement, Candidate[]>();
  const matcher = new Matcher();
  let order = 0;

  const add = (element: StyledElement, candidate: Candidate) => {
    const list = candidates.get(element);
    if (list) list.push(candidate);
    else candidates.set(element, [candidate]);
  };

  const applyRule = (rule: csstree.Rule) => {
    const declarations: CssDeclaration[] = [];
    rule.block.children.forEach((child) => {
      const declaration = safeDeclaration(child);
      if (declaration) declarations.push(declaration);
      else dropped.push("css declaration");
    });
    if (rule.prelude.type !== "SelectorList") {
      dropped.push("css rule");
      return;
    }
    rule.prelude.children.forEach((node) => {
      const selector = compileSelector(node);
      if (!selector) {
        dropped.push(`css selector ${csstree.generate(node)}`);
        return;
      }
      const last = selector.compounds.length - 1;
      for (const element of elements) {
        if (!matcher.matches(element, selector, last)) continue;
        for (const d of declarations) {
          add(element, { ...d, inline: false, specificity: selector.specificity, order });
          order += 1;
        }
      }
    });
    order += declarations.length;
  };

  for (const sheet of sheets) {
    const type = sheet.type?.trim().toLowerCase();
    if ((type && type !== "text/css") || !mediaApplies(sheet.media)) {
      dropped.push("stylesheet not for screen");
      continue;
    }
    const ast = parseStylesheet(sheet.css);
    if (ast.type !== "StyleSheet") continue;
    ast.children.forEach((node) => {
      if (node.type === "Rule") applyRule(node);
      else if (
        node.type === "Atrule" &&
        node.name.toLowerCase() === "media" &&
        node.prelude &&
        mediaListApplies(node.prelude) &&
        node.block
      ) {
        node.block.children.forEach((inner) => {
          if (inner.type === "Rule") applyRule(inner);
          else dropped.push("css rule");
        });
      } else {
        dropped.push(node.type === "Atrule" ? `css @${node.name}` : "css rule");
      }
    });
  }

  for (const element of elements) {
    const inline = element.attributes.get("style");
    const own = inline === undefined ? [] : parseStyleAttribute(inline).declarations;
    for (const d of own) {
      add(element, { ...d, inline: true, specificity: [0, 0, 0], order });
      order += 1;
    }
    const list = candidates.get(element);
    if (!list) {
      element.attributes.delete("style");
      continue;
    }
    const winners = new Map<string, Candidate>();
    for (const candidate of list) {
      const current = winners.get(candidate.property);
      if (!current || outranks(candidate, current)) winners.set(candidate.property, candidate);
    }
    const declarations = [...winners.values()]
      .sort((a, b) => (outranks(a, b) ? 1 : outranks(b, a) ? -1 : 0))
      .map(({ property, value }) => ({ property, value, important: false }));
    if (declarations.length === 0) element.attributes.delete("style");
    else element.attributes.set("style", serializeDeclarations(declarations));
  }
  return dropped;
}

/** Stylesheets with errors are still applied rule by rule: broken parts parse as raw nodes. */
function parseStylesheet(css: string): csstree.CssNode {
  try {
    return csstree.parse(css, {
      context: "stylesheet",
      parseCustomProperty: true,
      onParseError: () => undefined,
    });
  } catch {
    return csstree.parse("", { context: "stylesheet" });
  }
}
