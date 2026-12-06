/**
 * Template pages (03 · Template pages): `{{key}}` placeholders in the page `html`, a Mustache
 * subset with interpolation and sections only.
 *
 * - `{{name}}` and `{{ a.b.c }}` interpolate a value; `{{.}}` is the current item of a section.
 *   Missing keys, `null`, objects and arrays render empty.
 * - `{{#name}}…{{/name}}` renders its content once for a truthy value (with an object value as the
 *   context), once per item for a non-empty array, and not at all for a falsy value or `[]`.
 * - Anything else that looks like a tag (`{{{raw}}}`, `{{&raw}}`, `{{^inverted}}`, comments,
 *   partials, unbalanced sections) is left as written: there is no raw HTML.
 *
 * Values are data, never markup. They are HTML-escaped where they land (and CSS-escaped in
 * `<style>` and `style`), and left out where escaping cannot keep them inert: inside `<script>`,
 * in event handler and `srcdoc` attributes, in tag and attribute names, in the `content` of an
 * `http-equiv` meta, and when a URL attribute, once its tag is written and its references
 * decoded, is a `javascript:`, `vbscript:` or non-image `data:` URL.
 *
 * A render stops at hard limits (`TEMPLATE_LIMITS`) and then returns the template as written.
 */

export type TemplateData = Readonly<Record<string, unknown>>;

/** `path` is the name split at its dots, once, when the template is parsed. */
type Node =
  | { kind: "text"; text: string }
  | { kind: "value"; name: string; path: string[] }
  | { kind: "section"; name: string; path: string[]; children: Node[] };

const NAME = /^(?:\.|[\w-]+(?:\.[\w-]+)*)$/;
/** Longer placeholder names are left as written. */
export const MAX_NAME_LENGTH = 256;

/** Splits the template into text, interpolations and balanced sections. */
function parse(template: string): Node[] {
  const root: Node[] = [];
  const open: { name: string; raw: string; children: Node[]; parent: Node[] }[] = [];
  let current = root;
  const text = (value: string) => {
    if (!value) return;
    const last = current[current.length - 1];
    if (last?.kind === "text") last.text += value;
    else current.push({ kind: "text", text: value });
  };
  let index = 0;
  while (index < template.length) {
    const start = template.indexOf("{{", index);
    if (start === -1) break;
    const end = template.indexOf("}}", start + 2);
    if (end === -1) break;
    text(template.slice(index, start));
    const raw = template.slice(start, end + 2);
    index = end + 2;
    const body = template.slice(start + 2, end).trim();
    const sigil = body[0];
    const name = sigil === "#" || sigil === "/" ? body.slice(1).trim() : body;
    if (name.length > MAX_NAME_LENGTH || !NAME.test(name) || (sigil === "#" && name === ".")) {
      text(raw);
    } else if (sigil === "#") {
      const children: Node[] = [];
      open.push({ name, raw, children, parent: current });
      current = children;
    } else if (sigil === "/") {
      const section = open[open.length - 1];
      if (section?.name !== name) {
        text(raw);
        continue;
      }
      open.pop();
      current = section.parent;
      current.push({ kind: "section", name, path: name.split("."), children: section.children });
    } else {
      current.push({ kind: "value", name, path: name.split(".") });
    }
  }
  text(template.slice(index));
  // Unclosed sections stay as written, their content included.
  while (open.length > 0) {
    const section = open.pop()!;
    const children = current;
    current = section.parent;
    text(section.raw);
    for (const child of children) {
      if (child.kind === "text") text(child.text);
      else current.push(child);
    }
  }
  return root;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Looks `name` up through the context stack, innermost first; own properties only. A dotted name
 * walks nested objects, or matches a flat key written with the dots (`{"order.id": 1}`).
 */
function lookup(
  stack: readonly unknown[],
  { name, path }: { name: string; path: string[] },
): unknown {
  if (name === ".") return stack[stack.length - 1];
  const first = path[0] ?? "";
  for (let i = stack.length - 1; i >= 0; i--) {
    const context = stack[i];
    if (!isRecord(context)) continue;
    if (path.length > 1 && Object.hasOwn(context, name)) return context[name];
    if (!Object.hasOwn(context, first)) continue;
    let value: unknown = context[first];
    for (let j = 1; j < path.length; j++) {
      const key = path[j]!;
      if (!isRecord(value) || !Object.hasOwn(value, key)) return undefined;
      value = value[key];
    }
    return value;
  }
  return undefined;
}

function display(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  return "";
}

const ESCAPES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
  "/": "&#x2F;",
  "`": "&#x60;",
  "=": "&#x3D;",
  "\t": "&#9;",
  "\n": "&#10;",
  "\f": "&#12;",
  "\r": "&#13;",
  " ": "&#32;",
};

/** Escapes a value for HTML text and quoted attributes (the Mustache set). */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"'/`=]/g, (char) => ESCAPES[char]!);
}

/** Unquoted attribute values also end at whitespace. */
const escapeUnquoted = (value: string) =>
  value.replace(/[&<>"'/`=\t\n\f\r ]/g, (char) => ESCAPES[char]!);

/** Characters a value may keep as written in CSS; anything else is CSS-escaped. */
const CSS_SAFE = /[\w #%.,:+/-]/;

/**
 * Escapes a value for CSS (a `<style>` sheet or a `style` attribute) so that it stays one token:
 * `{ } ; ( ) \`, quotes, `<`, `*` and controls become `\hex ` escapes, so a value can close
 * neither a declaration, a block nor a string, and cannot call `url(` or `expression(`.
 */
export function escapeCss(value: string): string {
  let out = "";
  for (const char of value) {
    const code = char.codePointAt(0)!;
    out += code >= 0x80 || CSS_SAFE.test(char) ? char : `\\${code.toString(16)} `;
  }
  return out;
}

/*
 * Where an interpolation lands, tracked by a small HTML tokenizer over the output so far (the
 * template text and the escaped values already written).
 */
type State =
  | "data"
  | "tagOpen"
  | "endTagOpen"
  | "tagName"
  | "beforeAttrName"
  | "attrName"
  | "afterAttrName"
  | "beforeAttrValue"
  | "attrValueDouble"
  | "attrValueSingle"
  | "attrValueUnquoted"
  | "afterAttrValue"
  | "selfClosing"
  | "markupOpen"
  | "commentOpen"
  | "comment"
  | "bogusComment"
  | "rawText"
  | "plainText";

/** States inside a tag, from its name to its `>`. */
const IN_TAG = new Set<State>([
  "tagName",
  "beforeAttrName",
  "attrName",
  "afterAttrName",
  "beforeAttrValue",
  "attrValueDouble",
  "attrValueSingle",
  "attrValueUnquoted",
  "afterAttrValue",
  "selfClosing",
]);

/** Start tags whose content is raw text: their end tag is the only markup inside. */
const RAW_TEXT = new Set([
  "iframe",
  "noembed",
  "noframes",
  "noscript",
  "script",
  "style",
  "textarea",
  "title",
  "xmp",
]);

const isWhitespace = (char: string) =>
  char === " " || char === "\t" || char === "\n" || char === "\f" || char === "\r";
const isAlpha = (char: string) => /^[A-Za-z]$/.test(char);

/** An attribute of the current tag; its value, when written, spans `[start, end)` of the output. */
type Attribute = { name: string; start: number; end: number };

class Tokenizer {
  state: State = "data";
  /** Offset in the output of the next character fed. */
  private pos = 0;
  private tagName = "";
  private endTag = false;
  private attrs: Attribute[] = [];
  private attr: Attribute | null = null;
  /** Name of the raw text element we are in, and its last characters (lowercased). */
  rawName = "";
  private recent = "";
  /** Script data escape states of the HTML spec: after `<!--`, and after `<script` in there. */
  private escape: "none" | "escaped" | "double" = "none";
  private dashes = 0;
  private commentStart = false;
  private bang = false;

  constructor(private readonly onStartTag: (name: string, attrs: readonly Attribute[]) => void) {}

  get attrName(): string {
    return this.attr?.name ?? "";
  }

  feed(text: string): void {
    for (let i = 0; i < text.length; i++) {
      this.step(text[i]!);
      this.pos += 1;
    }
  }

  /** End of the output: an unfinished tag is checked like a finished one. */
  finish(): void {
    if (
      this.state === "attrValueDouble" ||
      this.state === "attrValueSingle" ||
      this.state === "attrValueUnquoted"
    ) {
      this.endValue();
    }
    if (IN_TAG.has(this.state) && !this.endTag) this.onStartTag(this.tagName, this.attrs);
  }

  private startTag(char: string, endTag: boolean): void {
    this.tagName = char.toLowerCase();
    this.endTag = endTag;
    this.attrs = [];
    this.attr = null;
    this.state = "tagName";
  }

  private emitTag(): void {
    const name = this.tagName;
    if (!this.endTag) this.onStartTag(name, this.attrs);
    if (!this.endTag && name === "plaintext") this.state = "plainText";
    else if (!this.endTag && RAW_TEXT.has(name)) {
      this.state = "rawText";
      this.rawName = name;
      this.recent = "";
      this.escape = "none";
    } else this.state = "data";
  }

  private startAttr(char: string): void {
    this.attr = { name: char.toLowerCase(), start: -1, end: -1 };
    this.attrs.push(this.attr);
    this.state = "attrName";
  }

  private startValue(state: State, start: number): void {
    if (this.attr) this.attr.start = start;
    this.state = state;
  }

  private endValue(): void {
    if (this.attr) this.attr.end = this.pos;
  }

  private step(char: string): void {
    switch (this.state) {
      case "data":
        if (char === "<") this.state = "tagOpen";
        return;
      case "tagOpen":
        if (char === "!") this.state = "markupOpen";
        else if (char === "/") this.state = "endTagOpen";
        else if (isAlpha(char)) this.startTag(char, false);
        else if (char === "?") this.state = "bogusComment";
        else {
          this.state = "data";
          this.step(char);
        }
        return;
      case "endTagOpen":
        if (isAlpha(char)) this.startTag(char, true);
        else if (char === ">") this.state = "data";
        else this.state = "bogusComment";
        return;
      case "tagName":
        if (isWhitespace(char)) this.state = "beforeAttrName";
        else if (char === "/") this.state = "selfClosing";
        else if (char === ">") this.emitTag();
        else this.tagName += char.toLowerCase();
        return;
      case "beforeAttrName":
        if (isWhitespace(char)) return;
        if (char === "/" || char === ">") {
          this.state = "afterAttrName";
          this.step(char);
        } else this.startAttr(char);
        return;
      case "attrName":
        if (isWhitespace(char)) this.state = "afterAttrName";
        else if (char === "/" || char === ">") {
          this.state = "afterAttrName";
          this.step(char);
        } else if (char === "=") this.state = "beforeAttrValue";
        else if (this.attr) this.attr.name += char.toLowerCase();
        return;
      case "afterAttrName":
        if (isWhitespace(char)) return;
        if (char === "/") this.state = "selfClosing";
        else if (char === "=") this.state = "beforeAttrValue";
        else if (char === ">") this.emitTag();
        else this.startAttr(char);
        return;
      case "beforeAttrValue":
        if (isWhitespace(char)) return;
        if (char === '"') this.startValue("attrValueDouble", this.pos + 1);
        else if (char === "'") this.startValue("attrValueSingle", this.pos + 1);
        else if (char === ">") this.emitTag();
        else {
          this.startValue("attrValueUnquoted", this.pos);
          this.step(char);
        }
        return;
      case "attrValueDouble":
      case "attrValueSingle":
        if (char === (this.state === "attrValueDouble" ? '"' : "'")) {
          this.endValue();
          this.state = "afterAttrValue";
        }
        return;
      case "attrValueUnquoted":
        if (isWhitespace(char)) {
          this.endValue();
          this.state = "beforeAttrName";
        } else if (char === ">") {
          this.endValue();
          this.emitTag();
        }
        return;
      case "afterAttrValue":
        if (isWhitespace(char)) this.state = "beforeAttrName";
        else if (char === "/") this.state = "selfClosing";
        else if (char === ">") this.emitTag();
        else {
          this.state = "beforeAttrName";
          this.step(char);
        }
        return;
      case "selfClosing":
        if (char === ">") this.emitTag();
        else {
          this.state = "beforeAttrName";
          this.step(char);
        }
        return;
      case "markupOpen":
        if (char === "-") this.state = "commentOpen";
        else this.state = char === ">" ? "data" : "bogusComment";
        return;
      case "commentOpen":
        if (char === "-") {
          this.state = "comment";
          this.dashes = 0;
          this.bang = false;
          this.commentStart = true;
        } else {
          this.state = "bogusComment";
          this.step(char);
        }
        return;
      case "comment":
        if (char === ">" && (this.dashes >= 2 || this.bang || this.commentStart)) {
          this.state = "data";
        } else if (char === "-") {
          this.dashes += 1;
          this.bang = false;
        } else if (char === "!" && this.dashes >= 2) {
          this.bang = true;
        } else {
          this.dashes = 0;
          this.bang = false;
          this.commentStart = false;
        }
        return;
      case "bogusComment":
        if (char === ">") this.state = "data";
        return;
      case "rawText":
        this.stepRaw(char);
        return;
      case "plainText":
        return;
    }
  }

  /**
   * Raw text ends only at `</name` followed by whitespace, `/` or `>`. In a script, `<!--` starts
   * the escaped state, where `<script` starts the double escaped state: there `</script` only
   * goes back to escaped, and `-->` ends both.
   */
  private stepRaw(char: string): void {
    const recent = this.recent;
    const script = this.rawName === "script";
    if (isWhitespace(char) || char === "/" || char === ">") {
      if (recent.endsWith(`</${this.rawName}`) && this.escape !== "double") {
        this.tagName = this.rawName;
        this.endTag = true;
        this.attrs = [];
        this.attr = null;
        this.state = "tagName";
        this.step(char);
        return;
      }
      if (script && this.escape === "double" && recent.endsWith("</script")) {
        this.escape = "escaped";
      } else if (script && this.escape === "escaped" && recent.endsWith("<script")) {
        this.escape = "double";
      }
    }
    this.recent = (recent + char.toLowerCase()).slice(-12);
    if (!script) return;
    if (this.escape === "none" && this.recent.endsWith("<!--")) this.escape = "escaped";
    else if (this.escape !== "none" && this.recent.endsWith("-->")) this.escape = "none";
  }

  /** Inside `<script>` (the end tag may be half written). */
  get inScript(): boolean {
    return this.state === "rawText" && this.rawName === "script";
  }

  /** Inside `<style>`. */
  get inStyle(): boolean {
    return this.state === "rawText" && this.rawName === "style";
  }
}

/** Attributes whose value is run as script or parsed as a document. */
const isActiveAttribute = (name: string) => name.startsWith("on") || name === "srcdoc";

/** Attributes holding a URL (SVG animation values included: they can set one). */
const URL_ATTRIBUTES = new Set([
  "action",
  "background",
  "by",
  "cite",
  "classid",
  "codebase",
  "data",
  "formaction",
  "from",
  "href",
  "icon",
  "longdesc",
  "manifest",
  "ping",
  "poster",
  "src",
  "to",
  "values",
  "xlink:href",
]);

const SAFE_DATA_URL = /^data:image\/(?:png|gif|jpe?g|webp|avif|bmp)[;,]/;
const SCHEMES = ["javascript:", "vbscript:", "data:"];

/** Named character references that can spell a URL scheme or hide its separators. */
const NAMED_REFERENCES: Readonly<Record<string, string>> = {
  amp: "&",
  AMP: "&",
  lt: "<",
  LT: "<",
  gt: ">",
  GT: ">",
  quot: '"',
  QUOT: '"',
  apos: "'",
  colon: ":",
  Tab: "\t",
  NewLine: "\n",
  sol: "/",
  lpar: "(",
  rpar: ")",
  period: ".",
  comma: ",",
  excl: "!",
  num: "#",
  nbsp: " ",
};

/** Decodes the character references of an attribute value, as the HTML parser does. */
function decodeAttribute(value: string): string {
  return value.replace(
    /&(?:#[xX]([0-9a-fA-F]+);?|#(\d+);?|([A-Za-z]+);)/g,
    (whole, hex: string | undefined, dec: string | undefined, name: string | undefined) => {
      if (name !== undefined) return NAMED_REFERENCES[name] ?? whole;
      const code = Number.parseInt(hex ?? dec ?? "", hex === undefined ? 10 : 16);
      return code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
        ? String.fromCodePoint(code)
        : "�";
    },
  );
}

/**
 * Whether a URL attribute value, as the browser decodes it, is a script URL. URL parsers trim
 * C0 controls and spaces at both ends and drop every tab or newline. Only what comes before the
 * first `/`, `?` or `#` can be a scheme: a URL with no `:` there is relative, hence safe. A
 * scheme still holding an undecoded `&` reference is not trusted.
 */
function unsafeUrl(value: string): boolean {
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) <= 0x20) start += 1;
  while (end > start && value.charCodeAt(end - 1) <= 0x20) end -= 1;
  const url = value
    .slice(start, end)
    .replace(/[\t\n\r]/g, "")
    .toLowerCase();
  const colon = url.indexOf(":");
  const separator = url.search(/[/?#]/);
  if (colon === -1 || (separator !== -1 && separator < colon)) return false;
  if (url.slice(0, colon).includes("&")) return true;
  return SCHEMES.some(
    (scheme) => url.startsWith(scheme) && (scheme !== "data:" || !SAFE_DATA_URL.test(url)),
  );
}

/**
 * Whether the values written into an attribute must go, judged on the whole tag once it is
 * written: a URL attribute that decodes to a script URL, or the `content` of an `http-equiv`
 * meta (a refresh can navigate anywhere).
 */
function unsafeAttribute(
  tag: string,
  attr: Attribute,
  attrs: readonly Attribute[],
  value: string,
): boolean {
  if (tag === "meta" && attr.name === "content") {
    return attrs.some((other) => other.name === "http-equiv");
  }
  return URL_ATTRIBUTES.has(attr.name) && unsafeUrl(decodeAttribute(value));
}

const ATTRIBUTE_VALUE = new Set<State>([
  "beforeAttrValue",
  "attrValueDouble",
  "attrValueSingle",
  "attrValueUnquoted",
]);

/** What an interpolated value becomes at the current position of the output. */
function place(tokenizer: Tokenizer, value: string): string {
  if (value === "") return "";
  switch (tokenizer.state) {
    case "data":
    case "comment":
    case "bogusComment":
    case "plainText":
      return escapeHtml(value);
    case "rawText":
      if (tokenizer.inScript) return "";
      return tokenizer.inStyle ? escapeCss(value) : escapeHtml(value);
    case "attrValueDouble":
    case "attrValueSingle":
    case "attrValueUnquoted":
    case "beforeAttrValue": {
      const name = tokenizer.attrName;
      if (isActiveAttribute(name)) return "";
      const css = name === "style" ? escapeCss(value) : value;
      const quoted = tokenizer.state === "attrValueDouble" || tokenizer.state === "attrValueSingle";
      return quoted ? escapeHtml(css) : escapeUnquoted(css);
    }
    default:
      // Tag names, attribute names and markup declarations are never built from data.
      return "";
  }
}

function truthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  return Boolean(value);
}

/**
 * Hard limits of one render, so that nested sections cannot freeze the editor: the section
 * depth, the work done (nodes rendered, section items and name segments looked up) and the
 * characters added to the template.
 */
export const TEMPLATE_LIMITS = { depth: 16, iterations: 100_000, output: 2_000_000 } as const;
export type TemplateLimit = keyof typeof TEMPLATE_LIMITS;

/** A render: the page `html`, or the template as written when `limit` was reached. */
export type TemplateRender = { html: string; limit: TemplateLimit | null };

class LimitReached extends Error {
  constructor(readonly limit: TemplateLimit) {
    super(`template limit reached: ${limit}`);
  }
}

type Span = { start: number; end: number };

/**
 * Resolves the placeholders of `template` (the page `html`) with `data`. Past a limit the
 * template comes back as written, with the limit that stopped it.
 */
export function renderTemplateReport(template: string, data: TemplateData): TemplateRender {
  if (!template.includes("{{")) return { html: template, limit: null };
  const cached = renders.get(data);
  if (cached?.template === template) return cached.render;
  const render = renderUncached(template, data);
  renders.set(data, { template, render });
  return render;
}

/** The last render of each dataset object: sources often change without touching the `html`. */
const renders = new WeakMap<object, { template: string; render: TemplateRender }>();

function renderUncached(template: string, data: TemplateData): TemplateRender {
  let output = "";
  let scanned = 0;
  let iterations = 0;
  /** Values written into attribute values of the current tag, and those dropped after all. */
  let spans: Span[] = [];
  const dropped: Span[] = [];
  const tokenizer = new Tokenizer((tag, attrs) => {
    if (spans.length === 0) return;
    for (const attr of attrs) {
      if (attr.start < 0) continue;
      const end = attr.end < 0 ? output.length : attr.end;
      const inside = spans.filter((span) => span.start >= attr.start && span.end <= end);
      if (inside.length > 0 && unsafeAttribute(tag, attr, attrs, output.slice(attr.start, end))) {
        dropped.push(...inside);
      }
    }
    spans = [];
  });
  const maxOutput = template.length + TEMPLATE_LIMITS.output;
  const resolve = (stack: readonly unknown[], node: { name: string; path: string[] }) => {
    iterations += node.path.length;
    if (iterations > TEMPLATE_LIMITS.iterations) throw new LimitReached("iterations");
    return lookup(stack, node);
  };
  const write = (nodes: readonly Node[], stack: readonly unknown[]) => {
    for (const node of nodes) {
      iterations += 1;
      if (iterations > TEMPLATE_LIMITS.iterations) throw new LimitReached("iterations");
      if (node.kind === "text") {
        output += node.text;
      } else if (node.kind === "value") {
        tokenizer.feed(output.slice(scanned));
        scanned = output.length;
        const value = place(tokenizer, display(resolve(stack, node)));
        if (value !== "" && ATTRIBUTE_VALUE.has(tokenizer.state)) {
          spans.push({ start: output.length, end: output.length + value.length });
        }
        output += value;
      } else {
        const value = resolve(stack, node);
        if (!truthy(value)) continue;
        if (stack.length > TEMPLATE_LIMITS.depth) throw new LimitReached("depth");
        const items: readonly unknown[] = Array.isArray(value) ? value : [value];
        for (const item of items) {
          iterations += 1;
          if (iterations > TEMPLATE_LIMITS.iterations) throw new LimitReached("iterations");
          write(node.children, [...stack, item]);
        }
      }
      if (output.length > maxOutput) throw new LimitReached("output");
    }
  };
  try {
    write(parse(template), [data]);
  } catch (error) {
    if (error instanceof LimitReached) return { html: template, limit: error.limit };
    throw error;
  }
  tokenizer.feed(output.slice(scanned));
  tokenizer.finish();
  if (dropped.length === 0) return { html: output, limit: null };
  let html = "";
  let from = 0;
  for (const span of dropped.sort((a, b) => a.start - b.start)) {
    html += output.slice(from, span.start);
    from = span.end;
  }
  return { html: html + output.slice(from), limit: null };
}

/** Resolves the placeholders of `template` (the page `html`) with `data`. */
export function renderTemplate(template: string, data: TemplateData): string {
  return renderTemplateReport(template, data).html;
}

/**
 * The keys a template reads from the dataset itself, in order of first use: interpolations and
 * sections outside any section. Keys inside a section are read from its items first.
 */
export function templateKeys(template: string): string[] {
  const keys = new Set<string>();
  if (!template.includes("{{")) return [];
  for (const node of parse(template)) {
    if (node.kind !== "text" && node.name !== ".") keys.add(node.name);
  }
  return [...keys];
}
