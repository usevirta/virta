/** `path` is the name split at its dots, once, when the template is parsed. */
export type TemplateNode =
  | { kind: "text"; text: string }
  | { kind: "value"; name: string; path: string[] }
  | { kind: "section"; name: string; path: string[]; children: TemplateNode[] };

const NAME = /^(?:\.|[\w-]+(?:\.[\w-]+)*)$/;
/** Longer placeholder names are left as written. */
export const MAX_NAME_LENGTH = 256;

/** Splits the template into text, interpolations and balanced sections. */
export function parse(template: string, tags?: Placeholder[]): TemplateNode[] {
  const root: TemplateNode[] = [];
  const open: {
    name: string;
    raw: string;
    tag: Placeholder;
    children: TemplateNode[];
    parent: TemplateNode[];
  }[] = [];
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
      const children: TemplateNode[] = [];
      const tag = { name, start, end: -1, kind: "open" as const };
      tags?.push(tag);
      open.push({ name, raw, children, parent: current, tag });
      current = children;
    } else if (sigil === "/") {
      const section = open[open.length - 1];
      if (section?.name !== name) {
        text(raw);
        continue;
      }
      section.tag.end = section.tag.start + section.raw.length;
      tags?.push({ name, start, end: index, kind: "close" });
      open.pop();
      current = section.parent;
      current.push({ kind: "section", name, path: name.split("."), children: section.children });
    } else {
      tags?.push({ name, start, end: index, kind: "value" });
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
export function lookup(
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

export type Placeholder = {
  name: string;
  start: number;
  end: number;
  kind: "open" | "close" | "value";
};

/** Source offsets preserve spaces and delimiters. Unmatched opening tags stay literal. */
export function placeholderRanges(text: string) {
  const tags: Placeholder[] = [];
  parse(text, tags);
  return tags.filter((tag) => tag.end >= 0);
}

/** Preview one representative item without expanding repeated sections on the board. */
export function placeholderSamples(text: string, dataset?: Record<string, unknown>) {
  const stack: unknown[] = [dataset];
  const previews = new Map<unknown, string | undefined>();
  return placeholderRanges(text).map((tag) => {
    if (tag.kind === "close") stack.pop();
    const value = dataset && lookup(stack, { name: tag.name, path: tag.name.split(".") });
    if (tag.kind === "open") stack.push(Array.isArray(value) ? value[0] : value);
    let sample = previews.get(value);
    if (value != null && !previews.has(value)) {
      try {
        sample = typeof value === "string" ? value : JSON.stringify(value);
      } catch {
        // A peer may have supplied data too deeply nested to serialize.
      }
      previews.set(value, sample);
    }
    return { ...tag, sample };
  });
}
