import { defaultTreeAdapter, html as htmlSpec, parseFragment } from "parse5";
import { parse } from "postcss";
import type { DefaultTreeAdapterTypes } from "parse5";
import type { AtRule, Declaration, Node as PostcssNode, Root, Rule } from "postcss";

/*
 * Email page checks (04 · Visual editor): constructs that email clients do not support, found in
 * the page source of a page of kind `email`. Warnings never block editing; export resolves what it
 * can (13 · Export) and the rest is the author's call.
 *
 * The list is data: `EMAIL_RULES` names every check in display order, `CSS_RULES` matches CSS
 * declarations and at-rules. JavaScript, custom elements and unresolved variables need the
 * document structure and are detected in code.
 */

export type EmailRuleId =
  | "javascript"
  | "custom-element"
  | "grid"
  | "position"
  | "float"
  | "flex-gap"
  | "custom-property"
  | "unresolved-variable"
  | "color-mix"
  | "web-font";

/** Every check, in the order warnings and passed checks are listed. */
export const EMAIL_RULES: readonly EmailRuleId[] = [
  "javascript",
  "custom-element",
  "grid",
  "position",
  "float",
  "flex-gap",
  "custom-property",
  "unresolved-variable",
  "color-mix",
  "web-font",
];

type CssRule = {
  id: EmailRuleId;
  /** Declaration property (lowercase) that triggers the rule. */
  property?: RegExp;
  /** Declaration value that triggers the rule, with `property` when both are given. */
  value?: RegExp;
  /** At-rule name (without `@`) that triggers the rule. */
  atRule?: RegExp;
};

/** CSS unsupported by common email clients (Outlook desktop, Gmail, Apple Mail). */
export const CSS_RULES: readonly CssRule[] = [
  { id: "grid", property: /^display$/, value: /\b(inline-)?grid\b/i },
  { id: "grid", property: /^grid(-|$)/ },
  { id: "position", property: /^position$/, value: /\b(relative|absolute|fixed|sticky)\b/i },
  { id: "float", property: /^float$/, value: /\b(left|right|inline-start|inline-end)\b/i },
  { id: "flex-gap", property: /^(gap|row-gap|column-gap)$/ },
  { id: "custom-property", property: /^--/ },
  { id: "color-mix", value: /\bcolor-mix\(/i },
  { id: "web-font", atRule: /^(font-face|import)$/i },
];

/** The page source field a warning points into, as the code editor tabs name them. */
export type EmailField = "html" | "css" | "js" | "managedCss";

export type EmailSource = Record<EmailField, string>;

/** One unsupported construct; lines and columns are 1-based, as Monaco markers use them. */
export type EmailWarning = {
  rule: EmailRuleId;
  field: EmailField;
  /** What was found: a tag, a property, an at-rule, a variable or an attribute. */
  subject: string;
  /** The element the construct belongs to, when the source says so. */
  vid: string | null;
  startLine: number;
  startColumn: number;
  endLine: number;
  endColumn: number;
};

export type EmailLintOptions = {
  /**
   * True when a custom property is a project variable that export can resolve (`--color-brand`).
   * Without it, every `var()` is unresolved.
   */
  isToken?: (property: string) => boolean;
  /**
   * The last warnings of the same page: a sheet that does not parse while it is being typed keeps
   * its earlier warnings instead of dropping them.
   */
  previous?: readonly EmailWarning[];
};

type Span = Pick<EmailWarning, "startLine" | "startColumn" | "endLine" | "endColumn">;
/** Where a CSS text starts in its field: line and column of its first character. */
type Origin = { line: number; column: number };
type Element = DefaultTreeAdapterTypes.Element;
type ParentNode = DefaultTreeAdapterTypes.ParentNode;

const TOP: Origin = { line: 1, column: 1 };
/**
 * Event handler attributes (HTML GlobalEventHandlers, WindowEventHandlers, pointer, touch,
 * animation and transition events): `onclick` runs script, `onion` or `one` do not.
 */
const EVENT_HANDLERS = new Set(
  [
    "abort auxclick beforeinput beforematch beforetoggle blur cancel canplay canplaythrough change",
    "click close contextlost contextmenu contextrestored copy cuechange cut dblclick drag dragend",
    "dragenter dragleave dragover dragstart drop durationchange emptied ended error focus focusin",
    "focusout formdata input invalid keydown keypress keyup load loadeddata loadedmetadata",
    "loadstart mousedown mouseenter mouseleave mousemove mouseout mouseover mouseup mousewheel",
    "paste pause play playing progress ratechange reset resize scroll scrollend",
    "securitypolicyviolation seeked seeking select selectionchange selectstart slotchange stalled",
    "submit suspend timeupdate toggle volumechange waiting wheel afterprint beforeprint",
    "beforeunload hashchange languagechange message messageerror offline online pagehide",
    "pagereveal pageshow pageswap popstate rejectionhandled storage unhandledrejection unload",
    "pointerdown pointerup pointermove pointerover pointerout pointerenter pointerleave",
    "pointercancel gotpointercapture lostpointercapture touchstart touchend touchmove touchcancel",
    "animationstart animationend animationiteration animationcancel transitionstart transitionend",
    "transitionrun transitioncancel",
  ]
    .join(" ")
    .split(" ")
    .map((event) => `on${event}`),
);
/** Attributes whose value is a URL, where a `javascript:` scheme runs script. */
const URL_ATTRIBUTES = new Set(["href", "src", "action", "formaction", "xlink:href"]);
/** Dashed names reserved by SVG and MathML: never custom elements (HTML custom element names). */
const RESERVED_DASHED = new Set([
  "annotation-xml",
  "color-profile",
  "font-face",
  "font-face-src",
  "font-face-uri",
  "font-face-format",
  "font-face-name",
  "missing-glyph",
]);

/** A URL as the browser reads its scheme: tabs and newlines removed, leading controls trimmed. */
function isJavascriptUrl(value: string): boolean {
  const url = value.replace(/[\t\n\r]/g, "");
  let start = 0;
  while (start < url.length && url.charCodeAt(start) <= 0x20) start += 1;
  return /^javascript:/i.test(url.slice(start));
}

function isCustomElement(element: Element): boolean {
  return (
    element.namespaceURI === htmlSpec.NS.HTML &&
    element.tagName.includes("-") &&
    !RESERVED_DASHED.has(element.tagName)
  );
}
const VAR_REFERENCE = /var\(\s*(--[\w-]+)/gi;
const MANAGED_SELECTOR = /\.virta-([a-z0-9]{8})\b/;

/** A position of a CSS text inside its field. */
function shift(origin: Origin, line: number, column: number) {
  return line === 1
    ? { line: origin.line, column: origin.column + column - 1 }
    : { line: origin.line + line - 1, column };
}

function nodeSpan(node: Declaration | AtRule, origin: Origin): Span {
  const start = node.source?.start ?? { line: 1, column: 1 };
  const end = node.source?.end ?? start;
  const from = shift(origin, start.line, start.column);
  const to = shift(origin, end.line, end.column + 1);
  return { startLine: from.line, startColumn: from.column, endLine: to.line, endColumn: to.column };
}

function parseCss(text: string): Root | null {
  try {
    return parse(text);
  } catch {
    // A sheet that does not parse is reported by the CSS editor, not here.
    return null;
  }
}

/** The vid of the managed rule a node sits in (`.virta-<vid>`), or null. */
function managedVid(node: Declaration | AtRule): string | null {
  let parent: PostcssNode | undefined = node.parent;
  while (parent) {
    if (parent.type === "rule") {
      const match = MANAGED_SELECTOR.exec((parent as Rule).selector);
      if (match) return match[1] ?? null;
    }
    parent = parent.parent;
  }
  return null;
}

type CssScan = {
  field: EmailField;
  origin: Origin;
  /** The element owning the CSS (a `style` attribute), when known. */
  vid: string | null;
  /** A whole span to report instead of each node's own (a `style` attribute). */
  span: Span | null;
};

class Linter {
  readonly warnings: EmailWarning[] = [];
  /** Custom properties the page declares itself; their `var()` uses are not reported twice. */
  private readonly declared = new Set<string>();
  private readonly references: { name: string; scan: CssScan; node: Declaration }[] = [];

  constructor(private readonly isToken: (property: string) => boolean) {}

  add(rule: EmailRuleId, field: EmailField, subject: string, vid: string | null, span: Span) {
    this.warnings.push({ rule, field, subject, vid, ...span });
  }

  css(root: Root, scan: CssScan) {
    root.walkAtRules((node) => {
      for (const rule of CSS_RULES) {
        if (rule.atRule?.test(node.name)) {
          this.add(
            rule.id,
            scan.field,
            `@${node.name}`,
            scan.vid,
            scan.span ?? nodeSpan(node, scan.origin),
          );
        }
      }
    });
    root.walkDecls((node) => {
      const property = node.prop.trim().toLowerCase();
      const vid = scan.vid ?? (scan.field === "managedCss" ? managedVid(node) : null);
      for (const rule of CSS_RULES) {
        if (rule.atRule) continue;
        if (rule.property && !rule.property.test(property)) continue;
        if (rule.value && !rule.value.test(node.value)) continue;
        this.add(rule.id, scan.field, property, vid, scan.span ?? nodeSpan(node, scan.origin));
      }
      if (property.startsWith("--")) this.declared.add(property);
      for (const match of node.value.matchAll(VAR_REFERENCE)) {
        this.references.push({ name: match[1] ?? "", scan: { ...scan, vid }, node });
      }
    });
  }

  /** Reported last: a page's own custom properties are known only once every sheet is read. */
  variables() {
    const seen = new Set<string>();
    for (const { name, scan, node } of this.references) {
      if (this.declared.has(name) || this.isToken(name)) continue;
      const span = scan.span ?? nodeSpan(node, scan.origin);
      const key = `${scan.field}:${span.startLine}:${span.startColumn}:${name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      this.add("unresolved-variable", scan.field, name, scan.vid, span);
    }
  }
}

function isElement(node: DefaultTreeAdapterTypes.ChildNode): node is Element {
  return "tagName" in node;
}

function lintHtml(linter: Linter, html: string) {
  const context = defaultTreeAdapter.createElement("body", htmlSpec.NS.HTML, []);
  const stack: ParentNode[] = [
    parseFragment(context, html, { sourceCodeLocationInfo: true, scriptingEnabled: true }),
  ];
  while (stack.length > 0) {
    const node = stack.pop()!;
    for (const child of node.childNodes) {
      if (!isElement(child)) continue;
      stack.push(child);
      if ("content" in child) stack.push(child.content);
      const location = child.sourceCodeLocation;
      const tag = location?.startTag;
      if (!location || !tag) continue;
      const vid = child.attrs.find((attr) => attr.name === "data-vid")?.value ?? null;
      const tagSpan: Span = {
        startLine: tag.startLine,
        startColumn: tag.startCol,
        endLine: tag.endLine,
        endColumn: tag.endCol,
      };
      if (child.tagName === "script") linter.add("javascript", "html", "script", vid, tagSpan);
      if (isCustomElement(child)) {
        linter.add("custom-element", "html", child.tagName, vid, tagSpan);
      }
      for (const attr of child.attrs) {
        const at = location.attrs?.[attr.name];
        const span: Span = at
          ? {
              startLine: at.startLine,
              startColumn: at.startCol,
              endLine: at.endLine,
              endColumn: at.endCol,
            }
          : tagSpan;
        const name = attr.name.toLowerCase();
        if (EVENT_HANDLERS.has(name) || (URL_ATTRIBUTES.has(name) && isJavascriptUrl(attr.value))) {
          linter.add("javascript", "html", name, vid, span);
        }
        if (name === "style") {
          // Declarations of a `style` attribute, reported on the attribute.
          const root = parseCss(`x{${attr.value}}`);
          if (root) linter.css(root, { field: "html", origin: TOP, vid, span });
        }
      }
      if (child.tagName === "style") {
        const text = child.childNodes[0];
        const at = text && "sourceCodeLocation" in text ? text.sourceCodeLocation : null;
        const value = text && "value" in text ? text.value : "";
        const root = at ? parseCss(value) : null;
        if (root && at) {
          linter.css(root, {
            field: "html",
            origin: { line: at.startLine, column: at.startCol },
            vid: null,
            span: null,
          });
        }
      }
    }
  }
}

/** Where the first code of a script starts (0-based offset), skipping comments; -1 if none. */
function firstCode(js: string): number {
  let i = 0;
  while (i < js.length) {
    const char = js[i]!;
    if (/\s/.test(char)) {
      i += 1;
    } else if (js.startsWith("//", i)) {
      const end = js.indexOf("\n", i);
      i = end < 0 ? js.length : end + 1;
    } else if (js.startsWith("/*", i)) {
      const end = js.indexOf("*/", i + 2);
      i = end < 0 ? js.length : end + 2;
    } else {
      return i;
    }
  }
  return -1;
}

/** A page script counts once, at its first line of code; comments and blank lines do not. */
function lintJs(linter: Linter, js: string) {
  const offset = firstCode(js);
  if (offset < 0) return;
  const before = js.slice(0, offset);
  const lineIndex = before.split("\n").length - 1;
  const lineStart = before.lastIndexOf("\n") + 1;
  const lineEnd = js.indexOf("\n", offset);
  const line = js.slice(lineStart, lineEnd < 0 ? js.length : lineEnd);
  linter.add("javascript", "js", "script", null, {
    startLine: lineIndex + 1,
    startColumn: offset - lineStart + 1,
    endLine: lineIndex + 1,
    endColumn: line.trimEnd().length + 1,
  });
}

/**
 * The unsupported constructs of a page, in source order per field. Pages other than `email` have
 * none.
 */
export function emailLint(
  kind: string,
  source: EmailSource,
  options: EmailLintOptions = {},
): EmailWarning[] {
  if (kind !== "email") return [];
  const linter = new Linter(options.isToken ?? (() => false));
  lintHtml(linter, source.html);
  for (const field of ["css", "managedCss"] as const) {
    const root = parseCss(source[field]);
    if (root) linter.css(root, { field, origin: TOP, vid: null, span: null });
    else {
      for (const warning of options.previous ?? []) {
        if (warning.field === field) linter.warnings.push(warning);
      }
    }
  }
  lintJs(linter, source.js);
  linter.variables();
  const order: EmailField[] = ["html", "css", "js", "managedCss"];
  return linter.warnings.sort(
    (a, b) =>
      order.indexOf(a.field) - order.indexOf(b.field) ||
      a.startLine - b.startLine ||
      a.startColumn - b.startColumn,
  );
}
