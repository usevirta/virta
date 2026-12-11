import type { Target } from "@virta/schema";

/** Kept local (as in the runtime) so the frame bundle does not pull the schema package in. */
const VID_ATTRIBUTE = "data-vid";
const VID_PATTERN = /^[0-9a-z]{8}$/;

export type ResolveVia = "vid" | "role" | "text" | "css";

export interface Resolution {
  element: Element;
  via: ResolveVia;
  /**
   * Set when a fallback found an element that carries its own vid: the snapshot should be
   * repaired to point at it. Elements without a vid (created by JS) never produce a proposal.
   */
  proposedVid?: string;
}

/**
 * Finds the element an action points at (05 · Target resolution): `[data-vid]` first, then the
 * fallbacks in order role + accessible name, visible text, CSS selector. Role and text only
 * consider rendered elements outside `aria-hidden="true"` subtrees. A fallback-only target (an
 * element without vid when recorded) skips the vid lookup and never proposes a repair.
 *
 * Ambiguity: when a fallback matches several elements, the first in document order wins. Text
 * matches nest (a button and the span inside it carry the same text); within the first such
 * chain the innermost interactive element wins, else the outermost one with a vid (the first in
 * document order), else the innermost one. So `<button data-vid=…><span>Save</span></button>`
 * gives the button.
 */
export function resolveTarget(doc: Document, target: Target): Resolution | null {
  if ("vid" in target) {
    const byVid = doc.querySelector(`[${VID_ATTRIBUTE}="${CSS.escape(target.vid)}"]`);
    if (byVid) return { element: byVid, via: "vid" };
  }

  const fallback = target.fallback;
  if (!fallback) return null;
  const found =
    (fallback.role !== undefined && byRole(doc, fallback.role, fallback.name)) ||
    (fallback.text !== undefined && byText(doc, fallback.text)) ||
    (fallback.css !== undefined && byCss(doc, fallback.css)) ||
    null;
  if (!found) return null;

  if (!("vid" in target)) return found;
  const vid = found.element.getAttribute(VID_ATTRIBUTE);
  return vid !== null && hasVid(found.element) ? { ...found, proposedVid: vid } : found;
}

/** How a target reads in errors: its vid, else its first fallback. */
export function describeTarget(target: Target): string {
  if ("vid" in target) return target.vid;
  const { role, name, text, css } = target.fallback;
  if (role !== undefined) return name ? `${role} "${name}"` : role;
  if (text !== undefined) return `"${text}"`;
  return css ?? "?";
}

/**
 * How many elements role + name and text each designate: role counts every rendered element
 * with that role and name; text counts the separate nests of matches (a button and the span
 * inside it carrying the same text are one). A fallback identifies its element when it is 1.
 */
export function countByRole(doc: Document, role: string, name: string | undefined): number {
  const wanted = name === undefined ? undefined : normalizeText(name);
  let count = 0;
  for (const element of doc.querySelectorAll("*")) {
    if (roleOf(element) !== role || !isShown(element)) continue;
    if (wanted === undefined || accessibleName(element) === wanted) count++;
  }
  return count;
}

export function countByText(doc: Document, text: string): number {
  const matches = textMatches(doc, text);
  return matches.filter((match, index) => !matches.slice(0, index).some((m) => m.contains(match)))
    .length;
}

/** Collapses whitespace runs and trims, the form recorded in `fallback.text` and `fallback.name`. */
export function normalizeText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function isShown(element: Element): boolean {
  return (
    element.checkVisibility({ visibilityProperty: true }) &&
    !element.closest('[aria-hidden="true"]')
  );
}

function hasVid(element: Element): boolean {
  return VID_PATTERN.test(element.getAttribute(VID_ATTRIBUTE) ?? "");
}

const INTERACTIVE = [
  "a[href]",
  "button",
  "input",
  "select",
  "textarea",
  "summary",
  "label",
  "[tabindex]",
  "[contenteditable]:not([contenteditable=false])",
  ...["button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "option"].map(
    (role) => `[role=${role}]`,
  ),
].join(",");

function byRole(doc: Document, role: string, name: string | undefined): Resolution | null {
  const wanted = name === undefined ? undefined : normalizeText(name);
  for (const element of doc.querySelectorAll("*")) {
    if (roleOf(element) !== role || !isShown(element)) continue;
    if (wanted === undefined || accessibleName(element) === wanted) return { element, via: "role" };
  }
  return null;
}

function textMatches(doc: Document, text: string): Element[] {
  const wanted = normalizeText(text);
  if (!wanted || !doc.body) return [];
  return [...doc.body.querySelectorAll("*")].filter(
    (element) => isShown(element) && normalizeText(textOf(element)) === wanted,
  );
}

function byText(doc: Document, text: string): Resolution | null {
  const matches = textMatches(doc, text);
  const first = matches[0];
  if (!first) return null;
  // Innermost first: the first match and the matches nested in it.
  const chain = matches.filter((match) => first.contains(match)).reverse();
  const element =
    chain.find((match) => match.matches(INTERACTIVE)) ??
    [...chain].reverse().find(hasVid) ??
    chain[0] ??
    first;
  return { element, via: "text" };
}

function byCss(doc: Document, selector: string): Resolution | null {
  try {
    const element = doc.querySelector(selector);
    return element ? { element, via: "css" } : null;
  } catch {
    // A stale or malformed selector is just a miss.
    return null;
  }
}

function textOf(element: Element): string {
  return (element instanceof HTMLElement ? element.innerText : element.textContent) ?? "";
}

const TAG_ROLES: Record<string, string> = {
  article: "article",
  aside: "complementary",
  button: "button",
  dialog: "dialog",
  footer: "contentinfo",
  form: "form",
  h1: "heading",
  h2: "heading",
  h3: "heading",
  h4: "heading",
  h5: "heading",
  h6: "heading",
  header: "banner",
  hr: "separator",
  li: "listitem",
  main: "main",
  nav: "navigation",
  ol: "list",
  option: "option",
  progress: "progressbar",
  section: "region",
  table: "table",
  td: "cell",
  textarea: "textbox",
  th: "columnheader",
  tr: "row",
  ul: "list",
};

const INPUT_ROLES: Record<string, string> = {
  button: "button",
  checkbox: "checkbox",
  email: "textbox",
  image: "button",
  number: "spinbutton",
  radio: "radio",
  range: "slider",
  reset: "button",
  search: "searchbox",
  submit: "button",
  tel: "textbox",
  text: "textbox",
  url: "textbox",
};

/** Explicit `role` (first token) or the implicit ARIA role of common HTML elements. */
export function roleOf(element: Element): string | null {
  const explicit = element.getAttribute("role")?.trim().split(/\s+/)[0];
  if (explicit) return explicit;
  if (element instanceof HTMLInputElement) return INPUT_ROLES[element.type] ?? null;
  if (element instanceof HTMLSelectElement)
    return element.multiple || element.size > 1 ? "listbox" : "combobox";
  if (element instanceof HTMLAnchorElement || element instanceof HTMLAreaElement)
    return element.hasAttribute("href") ? "link" : null;
  if (element instanceof HTMLImageElement)
    return element.getAttribute("alt") === "" ? "presentation" : "img";
  return TAG_ROLES[element.localName] ?? null;
}

const NAME_FROM_CONTENT = new Set([
  "button",
  "cell",
  "checkbox",
  "columnheader",
  "heading",
  "link",
  "listitem",
  "menuitem",
  "option",
  "radio",
  "row",
  "switch",
  "tab",
  "treeitem",
]);

/**
 * Simplified accessible name: aria-labelledby, aria-label, associated labels, alt or button
 * value, content for roles named from content, then title and placeholder. Normalized. Content
 * (also of labels) is computed recursively: text nodes, plus aria-label or alt of descendants.
 */
export function accessibleName(element: Element): string {
  const doc = element.ownerDocument;
  const labelledBy = element.getAttribute("aria-labelledby");
  if (labelledBy) {
    const parts = labelledBy
      .split(/\s+/)
      .map((id) => doc.getElementById(id))
      .filter((label) => label !== null)
      .map((label) => contentOf(label));
    const name = normalizeText(parts.join(" "));
    if (name) return name;
  }
  const candidates = [
    element.getAttribute("aria-label"),
    ...labelsOf(element),
    element instanceof HTMLImageElement || element instanceof HTMLAreaElement
      ? element.getAttribute("alt")
      : null,
    element instanceof HTMLInputElement && ["button", "submit", "reset"].includes(element.type)
      ? element.value
      : null,
    element instanceof HTMLInputElement && element.type === "image" ? element.alt : null,
    NAME_FROM_CONTENT.has(roleOf(element) ?? "") ? contentOf(element) : null,
    element.getAttribute("title"),
    element.getAttribute("placeholder"),
  ];
  for (const candidate of candidates) {
    const name = normalizeText(candidate ?? "");
    if (name) return name;
  }
  return "";
}

function labelsOf(element: Element): string[] {
  const labels =
    "labels" in element ? (element.labels as NodeListOf<HTMLLabelElement> | null) : null;
  return labels ? [normalizeText([...labels].map((label) => contentOf(label)).join(" "))] : [];
}

/** Text of a subtree for naming: hidden parts skipped, a descendant's aria-label or alt replacing it. */
function contentOf(element: Element): string {
  let text = "";
  for (const child of element.childNodes) {
    if (child.nodeType === Node.TEXT_NODE) text += child.textContent ?? "";
    if (!(child instanceof Element)) continue;
    // display: contents has no box of its own (checkVisibility is false): its children decide.
    const display = getComputedStyle(child).display;
    const shown = display === "contents" ? !child.closest('[aria-hidden="true"]') : isShown(child);
    if (!shown) continue;
    const label =
      child.getAttribute("aria-label")?.trim() ||
      (child instanceof HTMLImageElement || child instanceof HTMLAreaElement ? child.alt : "");
    const inner = label || contentOf(child);
    const inline = display.startsWith("inline") || display === "contents";
    text += inline ? inner : ` ${inner} `;
  }
  return text;
}
