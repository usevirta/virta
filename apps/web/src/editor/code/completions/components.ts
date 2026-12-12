import { isComponentSlotName, type Component } from "@virta/schema";
import type { ExternalComponent } from "@virta/schema/ops";
import type * as Monaco from "monaco-editor";

/*
 * Component completions of the HTML editors (04 · Code editor, M5-19): typing `<` suggests the
 * component tags the project sees (its library, then external tags of ESM imports); inside an
 * instance's opening tag its props and variant axes are suggested as attributes, with the options
 * of enum props and the values of variant axes, and `slot` takes the named slots of the instance
 * the element sits in. Everything is filtered by what is typed before anything is scanned.
 */

export type CatalogAttribute = {
  name: string;
  kind: "prop" | "variant";
  /** The prop type (`string`, `enum`...); `variant` for an axis. */
  detail: string;
  /** Enum options or axis values; empty when free. */
  values: readonly string[];
};

export type CatalogComponent = {
  tag: string;
  name: string;
  /** Library shown next to the tag, e.g. "Project library", "Acme Kit". */
  library: string;
  /** Version of a linked library; null for the project library and external tags. */
  version: string | null;
  external: boolean;
  attributes: readonly CatalogAttribute[];
  /** Named slots, for `slot="…"` on the instance's children. */
  slots: readonly string[];
};

export type ComponentCatalog = ReadonlyMap<string, CatalogComponent>;

export type CatalogLibrary = {
  name: string;
  /** Published version of a linked library; absent for the project library. */
  version?: string;
  components: readonly Component[];
};

/**
 * The catalog of the tags the project sees, by tag: the components of its libraries in order (the
 * project library first, then linked ones), then the external tags of enabled ESM imports. A tag
 * already taken stays with the first that has it.
 */
export function componentCatalog(
  libraries: readonly CatalogLibrary[],
  externals: readonly ExternalComponent[] = [],
): ComponentCatalog {
  const catalog = new Map<string, CatalogComponent>();
  for (const library of libraries) addLibrary(catalog, library);
  for (const external of externals) {
    if (catalog.has(external.tag)) continue;
    catalog.set(external.tag, {
      tag: external.tag,
      name: external.tag,
      library: external.importName,
      version: null,
      external: true,
      attributes: [],
      slots: [],
    });
  }
  return catalog;
}

function addLibrary(catalog: Map<string, CatalogComponent>, library: CatalogLibrary): void {
  for (const component of library.components) {
    if (catalog.has(component.tag)) continue;
    const attributes: CatalogAttribute[] = [];
    for (const axis of component.variants ?? []) {
      attributes.push({ name: axis.name, kind: "variant", detail: "variant", values: axis.values });
    }
    for (const prop of component.props) {
      if (attributes.some((attribute) => attribute.name === prop.name)) continue;
      attributes.push({
        name: prop.name,
        kind: "prop",
        detail: prop.type,
        values: prop.type === "enum" ? (prop.options ?? []) : [],
      });
    }
    catalog.set(component.tag, {
      tag: component.tag,
      name: component.name,
      library: library.name,
      version: library.version ?? null,
      external: false,
      attributes,
      slots: component.slots
        .map((slot) => slot.name)
        .filter((name) => name !== "" && isComponentSlotName(name)),
    });
  }
}

/** Where the cursor is, read from the text before it. */
export type HtmlContext =
  | { kind: "tag"; typed: string }
  | { kind: "attribute"; tag: string; typed: string; written: readonly string[] }
  | { kind: "value"; tag: string; attribute: string; typed: string; quote: string };

/** How far back an opening tag is looked for: long tags are rare, scanning a whole page is not. */
/**
 * How much text before the cursor the HTML scan reads: enough for nested instances, bounded so a
 * keystroke in a big page stays cheap. Markup further back counts as closed.
 */
export const HTML_WINDOW = 32_000;

const VOID = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);

/** Elements whose content is raw text: a `<` inside them never opens a tag. */
const RAW_TEXT = new Set(["script", "style", "textarea", "title"]);

type HtmlScan = {
  /** Offset in the scanned text of the `<` of a tag still open at its end; null otherwise. */
  tagStart: number | null;
  /** Elements opened and not closed before that point, outermost first. */
  open: string[];
};

const isNameStart = (char: string) => /[a-zA-Z]/.test(char);

/**
 * One linear pass over `text`, honoring comments, quoted attribute values (where `<` and `>`
 * are plain characters) and raw text elements.
 */
function scanHtml(text: string): HtmlScan {
  const open: string[] = [];
  let index = 0;
  while (index < text.length) {
    const lt = text.indexOf("<", index);
    if (lt === -1) break;
    if (text.startsWith("<!--", lt)) {
      const end = text.indexOf("-->", lt + 4);
      if (end === -1) return { tagStart: null, open };
      index = end + 3;
      continue;
    }
    const closing = text.charAt(lt + 1) === "/";
    const nameAt = closing ? lt + 2 : lt + 1;
    if (nameAt >= text.length) return { tagStart: lt, open };
    if (!isNameStart(text.charAt(nameAt))) {
      index = lt + 1;
      continue;
    }
    let cursor = nameAt;
    while (cursor < text.length && /[\w-]/.test(text.charAt(cursor))) cursor += 1;
    const tag = text.slice(nameAt, cursor).toLowerCase();
    // The rest of the tag: quotes hide `>` until they close.
    let quote = "";
    let selfClosing = false;
    while (cursor < text.length) {
      const char = text.charAt(cursor);
      if (quote) {
        if (char === quote) quote = "";
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === ">") {
        break;
      } else if (char === "/" && text.charAt(cursor + 1) === ">") {
        selfClosing = true;
      }
      cursor += 1;
    }
    if (cursor >= text.length) return { tagStart: lt, open };
    index = cursor + 1;
    if (closing) {
      const at = open.lastIndexOf(tag);
      if (at !== -1) open.length = at;
    } else if (!selfClosing && !VOID.has(tag)) {
      if (RAW_TEXT.has(tag)) {
        const end = text.toLowerCase().indexOf(`</${tag}`, index);
        if (end === -1) return { tagStart: null, open };
        index = end;
        continue;
      }
      open.push(tag);
    }
  }
  return { tagStart: null, open };
}

/** The last `HTML_WINDOW` characters of `before`. */
const windowOf = (before: string) =>
  before.length > HTML_WINDOW ? before.slice(before.length - HTML_WINDOW) : before;

/**
 * The context of the cursor at the end of `before`: typing a tag name after `<`, an attribute
 * name or an attribute value inside an opening tag; null anywhere else (text, closing tags,
 * comments, raw text).
 */
export function htmlContext(before: string): HtmlContext | null {
  const text = windowOf(before);
  const start = scanHtml(text).tagStart;
  if (start === null) return null;
  const inside = text.slice(start + 1);
  const name = /^([a-zA-Z][\w-]*)?/.exec(inside)?.[0] ?? "";
  if (name.length === inside.length) return { kind: "tag", typed: name };
  if (name === "") return null;
  // Walk the attributes after the tag name, honoring quotes; the scan saw no `>` closing it.
  const written: string[] = [];
  let index = name.length;
  while (index < inside.length) {
    const char = inside.charAt(index);
    if (/\s|\//.test(char)) {
      index += 1;
      continue;
    }
    const attribute = /^[^\s"'>/=]+/.exec(inside.slice(index))?.[0] ?? "";
    if (attribute === "") return null;
    index += attribute.length;
    if (index === inside.length) {
      return { kind: "attribute", tag: name.toLowerCase(), typed: attribute, written };
    }
    written.push(attribute.toLowerCase());
    while (index < inside.length && /\s/.test(inside.charAt(index))) index += 1;
    if (inside.charAt(index) !== "=") continue;
    index += 1;
    while (index < inside.length && /\s/.test(inside.charAt(index))) index += 1;
    const quote = inside.charAt(index);
    if (quote === '"' || quote === "'") {
      const close = inside.indexOf(quote, index + 1);
      if (close === -1) {
        return {
          kind: "value",
          tag: name.toLowerCase(),
          attribute: attribute.toLowerCase(),
          typed: inside.slice(index + 1),
          quote,
        };
      }
      index = close + 1;
    } else {
      const value = /^[^\s>]*/.exec(inside.slice(index))?.[0] ?? "";
      index += value.length;
    }
  }
  return { kind: "attribute", tag: name.toLowerCase(), typed: "", written };
}

/**
 * The tag of the element the opening tag at the end of `before` sits in: the innermost element
 * opened and not closed before it, within the last `HTML_WINDOW` characters; null at the top
 * level.
 */
export function parentTag(before: string): string | null {
  return scanHtml(windowOf(before)).open.at(-1) ?? null;
}

export type ComponentSuggestion = {
  label: string;
  insert: string;
  detail: string;
  /** Monaco item kind: a tag, an attribute or a value. */
  kind: "tag" | "attribute" | "value";
  /** Insert as a snippet (`attr="$1"`). */
  snippet?: boolean;
};

/** The suggestions for `before` (the text before the cursor), filtered by what is typed. */
export function componentSuggestions(
  catalog: ComponentCatalog,
  before: string,
): { typed: string; suggestions: ComponentSuggestion[] } | null {
  if (catalog.size === 0) return null;
  const context = htmlContext(before);
  if (context === null) return null;
  const typed = context.typed.toLowerCase();
  if (context.kind === "tag") {
    const suggestions: ComponentSuggestion[] = [];
    for (const component of catalog.values()) {
      if (!component.tag.startsWith(typed)) continue;
      suggestions.push({
        label: component.tag,
        insert: component.tag,
        detail: component.external
          ? `${component.library} · external`
          : `${component.library} · ${component.name}`,
        kind: "tag",
      });
    }
    return { typed: context.typed, suggestions };
  }
  if (context.kind === "attribute") {
    const suggestions: ComponentSuggestion[] = [];
    const component = catalog.get(context.tag);
    for (const attribute of component?.attributes ?? []) {
      if (!attribute.name.toLowerCase().startsWith(typed)) continue;
      if (context.written.includes(attribute.name.toLowerCase())) continue;
      suggestions.push({
        label: attribute.name,
        insert: `${attribute.name}="$1"`,
        detail: attribute.values.length
          ? `${attribute.detail}: ${attribute.values.join(" | ")}`
          : attribute.detail,
        kind: "attribute",
        snippet: true,
      });
    }
    if ("slot".startsWith(typed) && !context.written.includes("slot")) {
      const parent = catalog.get(parentTag(before) ?? "");
      if (parent && parent.slots.length > 0) {
        suggestions.push({
          label: "slot",
          insert: 'slot="$1"',
          detail: `${parent.tag}: ${parent.slots.join(" | ")}`,
          kind: "attribute",
          snippet: true,
        });
      }
    }
    return { typed: context.typed, suggestions };
  }
  const values =
    context.attribute === "slot"
      ? (catalog.get(parentTag(before) ?? "")?.slots ?? [])
      : (catalog
          .get(context.tag)
          ?.attributes.find((attribute) => attribute.name.toLowerCase() === context.attribute)
          ?.values ?? []);
  return {
    typed: context.typed,
    suggestions: values
      .filter((value) => value.toLowerCase().startsWith(typed))
      .map((value) => ({ label: value, insert: value, detail: context.attribute, kind: "value" })),
  };
}

type Languages = Pick<
  typeof Monaco.languages,
  "CompletionItemKind" | "CompletionItemInsertTextRule"
>;

/** A Monaco completion provider for HTML reading the catalog `getCatalog` returns now. */
export function componentCompletionProvider(
  languages: Languages,
  getCatalog: () => ComponentCatalog | null,
): Monaco.languages.CompletionItemProvider {
  const kinds = {
    tag: languages.CompletionItemKind.Class,
    attribute: languages.CompletionItemKind.Property,
    value: languages.CompletionItemKind.EnumMember,
  };
  return {
    triggerCharacters: ["<", " ", '"', "'"],
    provideCompletionItems(model, position) {
      const catalog = getCatalog();
      if (!catalog || catalog.size === 0) return { suggestions: [] };
      const offset = model.getOffsetAt(position);
      const from = model.getPositionAt(Math.max(0, offset - HTML_WINDOW));
      const before = model.getValueInRange({
        startLineNumber: from.lineNumber,
        startColumn: from.column,
        endLineNumber: position.lineNumber,
        endColumn: position.column,
      });
      const result = componentSuggestions(catalog, before);
      if (!result) return { suggestions: [] };
      const range = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: Math.max(1, position.column - result.typed.length),
        endColumn: position.column,
      };
      return {
        suggestions: result.suggestions.map((suggestion) => ({
          label: suggestion.label,
          kind: kinds[suggestion.kind],
          insertText: suggestion.insert,
          ...(suggestion.snippet
            ? { insertTextRules: languages.CompletionItemInsertTextRule.InsertAsSnippet }
            : {}),
          detail: suggestion.detail,
          range,
        })),
      };
    },
  };
}

let current: ComponentCatalog | null = null;
let registered = false;

/**
 * Keeps the component completions of HTML editors on the catalog of the open project; registers
 * the provider once (Monaco providers are global).
 */
export function setComponentCompletions(
  monaco: typeof Monaco,
  catalog: ComponentCatalog | null,
): void {
  current = catalog;
  if (registered) return;
  registered = true;
  monaco.languages.registerCompletionItemProvider(
    "html",
    componentCompletionProvider(monaco.languages, () => current),
  );
}
