/*
 * Structure actions of the visual editor (04 · Visual editor, Structure): what can be inserted
 * after the selected element and the markup it gets. The markup carries no vid: the html ops give
 * new elements theirs.
 */

/** Tags offered by Insert, in menu order; `h1`–`h6` form one group in the menu. */
export const INSERTABLE_TAGS = [
  "div",
  "section",
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "a",
  "button",
  "img",
  "input",
  "ul",
  "li",
] as const;

export type InsertableTag = (typeof INSERTABLE_TAGS)[number];

/** The container `Wrap in container` adds around the element. */
export const WRAPPER_TAG = "div";

/** Placeholder texts of inserted elements, in the user's language. */
export type InsertTexts = {
  text: string;
  heading: string;
  link: string;
  button: string;
  item: string;
};

const escapeText = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * The markup Insert writes for `tag`: visible content where the element would otherwise be empty
 * text (a paragraph, a heading, a link, a button, a list item), nothing in containers.
 */
export function insertMarkup(tag: InsertableTag, texts: InsertTexts): string {
  switch (tag) {
    case "div":
    case "section":
      return `<${tag}></${tag}>`;
    case "p":
      return `<p>${escapeText(texts.text)}</p>`;
    case "h1":
    case "h2":
    case "h3":
    case "h4":
    case "h5":
    case "h6":
      return `<${tag}>${escapeText(texts.heading)}</${tag}>`;
    case "a":
      return `<a href="#">${escapeText(texts.link)}</a>`;
    case "button":
      return `<button type="button">${escapeText(texts.button)}</button>`;
    case "img":
      return '<img src="" alt="">';
    case "input":
      return '<input type="text">';
    case "ul":
      return `<ul><li>${escapeText(texts.item)}</li></ul>`;
    case "li":
      return `<li>${escapeText(texts.item)}</li>`;
  }
}

/** Vids of the element carrying `vid` and of every element inside it, from the page source. */
export function subtreeVids(
  elements: ReadonlyMap<string, { children: readonly string[] }>,
  vid: string,
): string[] {
  const result: string[] = [];
  const stack = [vid];
  while (stack.length > 0) {
    const next = stack.pop()!;
    const element = elements.get(next);
    if (!element) continue;
    result.push(next);
    stack.push(...element.children);
  }
  return result;
}

const IN_LIST = ["li", "script", "template"] as const;
const IN_ROW_GROUP = ["tr", "script", "template"] as const;

/** Parents that only take some children (lists, tables, selects, description lists). */
const CHILDREN: Readonly<Record<string, readonly string[]>> = {
  ul: IN_LIST,
  ol: IN_LIST,
  menu: IN_LIST,
  table: ["caption", "colgroup", "thead", "tbody", "tfoot", "tr", "script", "template"],
  thead: IN_ROW_GROUP,
  tbody: IN_ROW_GROUP,
  tfoot: IN_ROW_GROUP,
  tr: ["td", "th", "script", "template"],
  colgroup: ["col", "template"],
  select: ["option", "optgroup", "hr", "script", "template"],
  optgroup: ["option", "script", "template"],
  dl: ["dt", "dd", "div", "script", "template"],
};

/** Children that only belong in some parents. */
const PARENTS: Readonly<Record<string, readonly string[]>> = {
  li: ["ul", "ol", "menu"],
  tr: ["table", "thead", "tbody", "tfoot"],
  td: ["tr"],
  th: ["tr"],
  thead: ["table"],
  tbody: ["table"],
  tfoot: ["table"],
  caption: ["table"],
  colgroup: ["table"],
  col: ["colgroup"],
  option: ["select", "optgroup", "datalist"],
  optgroup: ["select"],
  dt: ["dl", "div"],
  dd: ["dl", "div"],
};

/**
 * Whether a `child` element may sit directly in `parent` (`null`: the body) by the HTML content
 * models of lists, tables, selects and description lists: a `ul` takes only `li`, an `li` goes
 * only in a list, and so on. Other parents and children are not restricted here (the html ops
 * refuse what the parser would restructure).
 */
export function fitsIn(parent: string | null, child: string): boolean {
  const children = parent === null ? undefined : CHILDREN[parent];
  if (children && !children.includes(child)) return false;
  const parents = PARENTS[child];
  return !parents || (parent !== null && parents.includes(parent));
}
