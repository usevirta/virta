import { applyEdits, collectVidElements } from "@virta/schema/vid";
import { scanAttributes } from "../html";
import {
  breakpointMedia,
  declarationValue,
  findContainer,
  managedClassName,
  managedMedia,
  ManagedCssError,
  mediaParams,
  mergeDeclarations,
  parseManagedCss,
  propertyKey,
  vidRules,
} from "./read";
import type { ManagedBreakpoints, MediaCondition } from "./read";
import type { TextEdit } from "@virta/schema/vid";
import type { AtRule, ChildNode, Container, Declaration, Root, Rule } from "postcss";

/*
 * Writers for `managedCss` and the `virta-<vid>` class. Every function returns the new text and
 * the minimal edits against the input (sorted, non-overlapping: `applyEdits(input, edits)`
 * gives the new text; on a `Y.Text`, apply them back to front). Text outside the touched
 * declarations, rules and blocks is never rewritten, so hand-written rules are preserved.
 */

export interface ManagedCssResult {
  css: string;
  edits: TextEdit[];
}

export interface SetDeclarationsInput {
  vid: string;
  /** Breakpoint id; the default breakpoint writes base rules (see `breakpointMedia`). */
  breakpoint: string;
  /** Property → value; `null` removes the declaration. Values may end with `!important`. */
  decls: Readonly<Record<string, string | null>>;
}

const MAX_VALUE_LENGTH = 4096;
const CUSTOM_PROPERTY = /^--[A-Za-z0-9_-]+$/;
const STANDARD_PROPERTY = /^-?[A-Za-z][A-Za-z0-9-]*$/;
const IMPORTANT = /!\s*important\s*$/i;
/** Control characters other than tab, LF, FF and CR. */
function hasControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if ((c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0c && c !== 0x0d) || c === 0x7f) {
      return true;
    }
  }
  return false;
}

interface ValueChange {
  prop: string;
  /** Value without the priority. */
  value: string;
  important: boolean;
}

function invalidValue(prop: string, value: string, reason: string): ManagedCssError {
  return new ManagedCssError("invalid-value", `Invalid value for ${prop} (${reason}): ${value}`);
}

function validateProperty(prop: string): string {
  const name = prop.trim();
  if (!CUSTOM_PROPERTY.test(name) && !STANDARD_PROPERTY.test(name)) {
    throw new ManagedCssError("invalid-property", `Invalid property name: ${prop}`);
  }
  return propertyKey(name);
}

/** End index of the string starting at `start` (its closing quote), or -1 when unterminated. */
function stringEnd(value: string, start: number): number {
  const quote = value[start];
  for (let i = start + 1; i < value.length; i++) {
    const c = value[i];
    if (c === "\\") i++;
    else if (c === quote) return i;
    else if (c === "\n" || c === "\r" || c === "\f") return -1;
  }
  return -1;
}

const CLOSERS: Readonly<Record<string, string>> = { "(": ")", "[": "]" };

/**
 * Accepts a declaration value only when it cannot end the declaration or the rule, open a
 * comment or leave a string or bracket unterminated. Stricter than CSS: `;`, `{`, `}`, `!`,
 * comments and HTML comment markers are refused outside strings even where CSS would allow them.
 */
function validateValue(prop: string, raw: string): ValueChange {
  let value = raw.trim();
  const important = IMPORTANT.exec(value);
  if (important) value = value.slice(0, important.index).trimEnd();
  if (value === "") throw invalidValue(prop, raw, "empty");
  if (value.length > MAX_VALUE_LENGTH) throw invalidValue(prop, raw, "too long");
  if (hasControlCharacter(value)) throw invalidValue(prop, raw, "control character");
  const open: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const c = value[i]!;
    if (c === "\\") {
      const next = value[i + 1];
      if (next === undefined || next === "\n" || next === "\r" || next === "\f") {
        throw invalidValue(prop, raw, "dangling escape");
      }
      i++;
    } else if (c === '"' || c === "'") {
      const end = stringEnd(value, i);
      if (end === -1) throw invalidValue(prop, raw, "unterminated string");
      i = end;
    } else if (c in CLOSERS) {
      open.push(CLOSERS[c]!);
    } else if (c === ")" || c === "]") {
      if (open.pop() !== c) throw invalidValue(prop, raw, "unbalanced brackets");
    } else if (c === ";" || c === "{" || c === "}" || c === "!") {
      throw invalidValue(prop, raw, `"${c}" outside a string`);
    } else if (
      (c === "/" && value[i + 1] === "*") ||
      value.startsWith("<!--", i) ||
      value.startsWith("-->", i)
    ) {
      throw invalidValue(prop, raw, "comment");
    }
  }
  if (open.length > 0) throw invalidValue(prop, raw, "unbalanced brackets");
  return { prop: prop.trim(), value, important: important !== null };
}

/**
 * A declaration as the managed sheet would accept it: the property name and the value without
 * its priority, or a `ManagedCssError` (`invalid-property`, `invalid-value`). Other writers of
 * visual editor styles (Tailwind classes) validate with the same rules.
 */
export function validateDeclaration(
  prop: string,
  raw: string,
): { prop: string; value: string; important: boolean } {
  validateProperty(prop);
  const change = validateValue(prop, raw);
  const name = change.prop.startsWith("--") ? change.prop : change.prop.toLowerCase();
  return { prop: name, value: change.value, important: change.important };
}

function changeText(change: ValueChange): string {
  return change.important ? `${change.value} !important` : change.value;
}

function startOf(node: ChildNode): number {
  const offset = node.source?.start?.offset;
  if (offset === undefined) throw new ManagedCssError("unsafe-edit", "Node without a position");
  return offset;
}

function endOf(node: ChildNode): number {
  const offset = node.source?.end?.offset;
  if (offset === undefined) throw new ManagedCssError("unsafe-edit", "Node without a position");
  return offset;
}

/** Start of a node including the whitespace before it, when that whitespace is where expected. */
function startWithBefore(css: string, node: ChildNode): number {
  const start = startOf(node);
  const before = node.raws.before ?? "";
  return css.slice(start - before.length, start) === before ? start - before.length : start;
}

/** Indentation of the line holding `offset`. */
function lineIndent(css: string, offset: number): string {
  const lineStart = css.lastIndexOf("\n", offset - 1) + 1;
  return /^[ \t]*/.exec(css.slice(lineStart, offset))![0];
}

/** Offset just after the `{` opening a rule or at-rule body. */
function bodyStart(css: string, node: Rule | AtRule): number {
  const brace = css.indexOf("{", startOf(node));
  if (brace === -1 || brace >= endOf(node)) {
    throw new ManagedCssError("unsafe-edit", "Block without a body");
  }
  return brace + 1;
}

/**
 * Removes children of `parent`. Each run of adjacent removed nodes becomes one edit: it takes
 * the whitespace before the run with it, or, for a run at the start of its parent, the
 * whitespace up to the next node, so the remaining layout keeps its shape.
 */
function removalEdits(css: string, parent: Container, removed: ReadonlySet<ChildNode>): TextEdit[] {
  const edits: TextEdit[] = [];
  const nodes = parent.nodes ?? [];
  let i = 0;
  while (i < nodes.length) {
    if (!removed.has(nodes[i]!)) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < nodes.length && removed.has(nodes[j + 1]!)) j++;
    const first = nodes[i]!;
    const next = nodes[j + 1];
    let from: number;
    let to: number;
    if (i === 0 && next) {
      from = startOf(first);
      to = startOf(next);
    } else {
      from = startWithBefore(css, first);
      to = endOf(nodes[j]!);
    }
    edits.push({ index: from, deleteCount: to - from, insert: "" });
    i = j + 1;
  }
  return edits;
}

/** Replaces only the value (and priority) of a declaration, keeping its name and spacing. */
function replaceValueEdit(css: string, decl: Declaration, change: ValueChange): TextEdit {
  const start = startOf(decl);
  let end = endOf(decl);
  if (css[end - 1] === ";") end--;
  while (end > start && /\s/.test(css[end - 1]!)) end--;
  const head = `${decl.prop}${decl.raws.between ?? ":"}`;
  const valueStart = css.startsWith(head, start) ? start + head.length : -1;
  if (valueStart === -1 || valueStart > end) {
    return {
      index: start,
      deleteCount: end - start,
      insert: `${decl.prop}: ${changeText(change)}`,
    };
  }
  return { index: valueStart, deleteCount: end - valueStart, insert: changeText(change) };
}

/** Appends declarations at the end of an existing rule, after its last kept child. */
function appendEdit(
  css: string,
  rule: Rule,
  appends: readonly ValueChange[],
  removed: ReadonlySet<ChildNode>,
): TextEdit {
  const sample = rule.nodes.find((node) => node.type === "decl" && node.raws.before !== undefined);
  const separator = sample?.raws.before ?? `\n${lineIndent(css, startOf(rule))}  `;
  const text = appends.map((change) => `${separator}${change.prop}: ${changeText(change)};`);
  const kept = rule.nodes.filter((node) => !removed.has(node));
  const last = kept.at(-1);
  if (!last) return { index: bodyStart(css, rule), deleteCount: 0, insert: text.join("") };
  const end = endOf(last);
  const semicolon = last.type === "decl" && css[end - 1] !== ";" ? ";" : "";
  return { index: end, deleteCount: 0, insert: semicolon + text.join("") };
}

function ruleText(selector: string, changes: readonly ValueChange[], indent: string): string {
  const lines = changes.map((change) => `${indent}  ${change.prop}: ${changeText(change)};`);
  return `${indent}${selector} {\n${lines.join("\n")}\n${indent}}`;
}

/** Sort key of managed media blocks: wider breakpoints ascending, then narrower descending. */
function mediaRank(condition: MediaCondition): [number, number] {
  return condition.feature === "min-width" ? [0, condition.width] : [1, -condition.width];
}

function rankAfter(a: MediaCondition, b: MediaCondition): boolean {
  const [a0, a1] = mediaRank(a);
  const [b0, b1] = mediaRank(b);
  return a0 > b0 || (a0 === b0 && a1 > b1);
}

/** Inserts a rule (and its media block when missing) for an element that has none there. */
function createEdit(
  css: string,
  root: Root,
  container: Root | AtRule | null,
  condition: MediaCondition | null,
  selector: string,
  changes: readonly ValueChange[],
): TextEdit {
  const managed = root.nodes.filter((node) => managedMedia(node) !== null);
  const lastNode = root.nodes.at(-1);
  const append = (block: string): TextEdit =>
    lastNode
      ? { index: endOf(lastNode), deleteCount: 0, insert: `\n\n${block}` }
      : { index: 0, deleteCount: 0, insert: `${block}\n` };

  if (!condition) {
    // Base rules precede every media block so that the overrides win the cascade.
    const block = ruleText(selector, changes, "");
    const firstMedia = managed[0];
    if (firstMedia) return { index: startOf(firstMedia), deleteCount: 0, insert: `${block}\n\n` };
    return append(block);
  }

  if (container && container.type === "atrule") {
    const last = container.nodes?.at(-1);
    if (!last) {
      return {
        index: bodyStart(css, container),
        deleteCount: 0,
        insert: `\n${ruleText(selector, changes, "  ")}\n`,
      };
    }
    const indent = lineIndent(css, startOf(last));
    return {
      index: endOf(last),
      deleteCount: 0,
      insert: `\n${ruleText(selector, changes, indent)}`,
    };
  }

  const block = `@media ${mediaParams(condition)} {\n${ruleText(selector, changes, "  ")}\n}`;
  const following = managed.find((node) => rankAfter(managedMedia(node)!, condition));
  if (following) return { index: startOf(following), deleteCount: 0, insert: `${block}\n\n` };
  const lastMedia = managed.at(-1);
  if (lastMedia) return { index: endOf(lastMedia), deleteCount: 0, insert: `\n\n${block}` };
  return append(block);
}

function sortEdits(edits: TextEdit[]): TextEdit[] {
  return edits.sort((a, b) => a.index - b.index || a.deleteCount - b.deleteCount);
}

function sameDeclarations(a: ReadonlyMap<string, string>, b: ReadonlyMap<string, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [key, value] of a) if (b.get(key) !== value) return false;
  return true;
}

const BOM = "\uFEFF";

/**
 * postcss drops a leading byte order mark before computing source offsets: edit the sheet
 * without it and shift the edits back into the full text.
 */
function withoutBom(css: string, write: (sheet: string) => ManagedCssResult): ManagedCssResult {
  if (!css.startsWith(BOM)) return write(css);
  const result = write(css.slice(BOM.length));
  return {
    css: BOM + result.css,
    edits: result.edits.map((edit) => ({ ...edit, index: edit.index + BOM.length })),
  };
}

/** Parses a sheet produced by an edit; a failure means the edit, not the input, is at fault. */
function parseEdited(css: string, code: "invalid-value" | "unsafe-edit"): Root {
  try {
    return parseManagedCss(css);
  } catch {
    throw new ManagedCssError(code, "The edited sheet does not parse");
  }
}

/**
 * Writes declarations for an element at a breakpoint (see `breakpointMedia` for the media query
 * strategy). An existing declaration is updated in place (the last one, which wins); a new one is
 * appended to the element's last rule, or a rule is created: base rules before the first media
 * block, media blocks in cascade order. `null` removes every declaration of that property for the
 * element there; a rule left without declarations is removed, and so is a media block left empty.
 *
 * Base declarations only go to rules placed before the first managed media block, so the media
 * overrides keep winning the cascade. A declaration of a written property found in a base rule
 * after the media blocks (hand-written there) is removed.
 * Idempotent: writing values already in place produces no edits.
 */
export function setDeclarations(
  css: string,
  input: SetDeclarationsInput,
  breakpoints: ManagedBreakpoints,
): ManagedCssResult {
  const selector = `.${managedClassName(input.vid)}`;
  const condition = breakpointMedia(input.breakpoint, breakpoints);
  const changes = new Map<string, ValueChange | null>();
  for (const [prop, value] of Object.entries(input.decls)) {
    const key = validateProperty(prop);
    changes.set(key, value === null ? null : validateValue(prop, value));
  }
  return withoutBom(css, (sheet) =>
    writeDeclarations(sheet, input.vid, selector, condition, changes),
  );
}

function writeDeclarations(
  css: string,
  vid: string,
  selector: string,
  condition: MediaCondition | null,
  changes: ReadonlyMap<string, ValueChange | null>,
): ManagedCssResult {
  const root = parseManagedCss(css);
  const container = findContainer(root, condition);
  const rules = container ? vidRules(container, vid) : [];
  // Rules a declaration may be written to: in the root, only those before the first media block.
  const firstMedia = root.nodes.findIndex((node) => managedMedia(node) !== null);
  const writable =
    container === root && firstMedia !== -1
      ? rules.filter((rule) => root.index(rule) < firstMedia)
      : rules;
  const removed = new Set<ChildNode>();
  const updates = new Map<Declaration, ValueChange>();
  const appends: ValueChange[] = [];
  for (const [key, change] of changes) {
    const occurrences = rules.flatMap((rule) =>
      rule.nodes.filter(
        (node): node is Declaration => node.type === "decl" && propertyKey(node.prop) === key,
      ),
    );
    const inWritable = occurrences.filter((decl) => writable.includes(decl.parent as Rule));
    if (change === null) {
      for (const decl of occurrences) removed.add(decl);
      continue;
    }
    for (const decl of occurrences) if (!inWritable.includes(decl)) removed.add(decl);
    const last = inWritable.at(-1);
    if (!last) appends.push(change);
    else if (declarationValue(last) !== changeText(change)) updates.set(last, change);
  }

  const edits: TextEdit[] = [];
  const target = writable.at(-1);
  const emptied = new Set<ChildNode>(
    rules.filter(
      (rule) =>
        !(rule === target && appends.length > 0) &&
        rule.nodes.some((node) => removed.has(node)) &&
        rule.nodes.every((node) => node.type !== "decl" || removed.has(node)),
    ),
  );
  const media = container?.type === "atrule" ? container : null;
  if (media && emptied.size > 0 && media.nodes!.every((node) => emptied.has(node))) {
    edits.push(...removalEdits(css, root, new Set([media])));
  } else {
    if (container) edits.push(...removalEdits(css, container, emptied));
    for (const rule of rules) {
      if (emptied.has(rule)) continue;
      edits.push(...removalEdits(css, rule, removed));
      for (const node of rule.nodes) {
        const change = node.type === "decl" ? updates.get(node) : undefined;
        if (change) edits.push(replaceValueEdit(css, node as Declaration, change));
      }
      if (rule === target && appends.length > 0) {
        edits.push(appendEdit(css, rule, appends, removed));
      }
    }
    if (!target && appends.length > 0) {
      edits.push(createEdit(css, root, container, condition, selector, appends));
    }
  }

  if (edits.length === 0) return { css, edits };
  sortEdits(edits);
  const result = applyEdits(css, edits);

  // The written values must read back exactly, and nothing else may change for the element.
  const expected = mergeDeclarations(rules);
  for (const [key, change] of changes) {
    if (change === null) expected.delete(key);
    else expected.set(key, changeText(change));
  }
  const after = findContainer(parseEdited(result, "invalid-value"), condition);
  const actual = after ? mergeDeclarations(vidRules(after, vid)) : new Map<string, string>();
  if (!sameDeclarations(expected, actual)) {
    throw new ManagedCssError("unsafe-edit", "Declarations do not read back as written");
  }
  return { css: result, edits };
}

/** Structure of a sheet without formatting: selectors, at-rules and declarations, in order. */
function outline(container: Container, skip: ReadonlySet<ChildNode> = new Set()): string {
  return (container.nodes ?? [])
    .map((node) => {
      if (skip.has(node)) return "";
      if (node.type === "decl") return `${propertyKey(node.prop)}:${declarationValue(node)};`;
      if (node.type === "rule") return `${node.selector.trim()}{${outline(node, skip)}}`;
      if (node.type === "atrule") return `@${node.name} ${node.params}{${outline(node, skip)}}`;
      return "";
    })
    .join("");
}

/**
 * Removes every `.virta-<vid>` rule, at the top level and in top-level media blocks, and the
 * media blocks left empty. Other rules, including compound selectors naming the class, stay.
 */
export function removeVid(css: string, vid: string): ManagedCssResult {
  managedClassName(vid);
  return withoutBom(css, (sheet) => {
    const root = parseManagedCss(sheet);
    const topLevel = new Set<ChildNode>(vidRules(root, vid));
    const inner = new Set<ChildNode>();
    const edits: TextEdit[] = [];
    for (const node of root.nodes) {
      if (node.type !== "atrule" || node.name.toLowerCase() !== "media" || !node.nodes) continue;
      const rules = vidRules(node, vid);
      if (rules.length === 0) continue;
      if (rules.length === node.nodes.length) {
        topLevel.add(node);
      } else {
        for (const rule of rules) inner.add(rule);
        edits.push(...removalEdits(sheet, node, new Set(rules)));
      }
    }
    edits.push(...removalEdits(sheet, root, topLevel));
    if (edits.length === 0) return { css: sheet, edits };
    sortEdits(edits);
    const result = applyEdits(sheet, edits);

    // Everything else must read back unchanged.
    const expected = outline(root, new Set([...topLevel, ...inner]));
    if (outline(parseEdited(result, "unsafe-edit")) !== expected) {
      throw new ManagedCssError("unsafe-edit", "The sheet does not read back as expected");
    }
    return { css: result, edits };
  });
}

/**
 * Adds the `virta-<vid>` class to the element carrying `vid` in the page `html`, as one minimal
 * edit: appended inside an existing quoted `class` value, a `class` attribute added after the
 * last attribute otherwise. Idempotent; other classes and attributes are kept as written.
 */
export function ensureClass(html: string, vid: string): { html: string; edits: TextEdit[] } {
  const className = managedClassName(vid);
  const matches = collectVidElements(html).filter((element) => element.attribute?.value === vid);
  if (matches.length === 0) throw new ManagedCssError("unknown-vid", `Unknown vid: ${vid}`);
  if (matches.length > 1) throw new ManagedCssError("duplicate-vid", `Duplicate vid: ${vid}`);
  const element = matches[0]!;
  const scanned = element.editable ? scanAttributes(html, element.nameEnd) : null;
  if (!scanned || scanned.end !== element.end) {
    throw new ManagedCssError("unsafe-edit", `Start tag of ${vid} cannot be edited safely`);
  }

  const attribute = scanned.attributes.find((a) => a.name === "class");
  let edit: TextEdit;
  if (!attribute) {
    const index = scanned.attributes.reduce(
      (end, a) => Math.max(end, a.valueSpanEnd),
      element.nameEnd,
    );
    edit = { index, deleteCount: 0, insert: ` class="${className}"` };
  } else if (attribute.valueSpanEnd === attribute.nameEnd) {
    edit = { index: attribute.nameEnd, deleteCount: 0, insert: `="${className}"` };
  } else {
    const raw = html.slice(attribute.valueSpanStart, attribute.valueSpanEnd);
    const quoted = raw[0] === '"' || raw[0] === "'";
    const value = quoted ? raw.slice(1, -1) : raw;
    if (value.split(/[\t\n\f\r ]+/).includes(className)) return { html, edits: [] };
    if (quoted) {
      const space = value === "" || /[\t\n\f\r ]$/.test(value) ? "" : " ";
      edit = { index: attribute.valueSpanEnd - 1, deleteCount: 0, insert: space + className };
    } else {
      edit = {
        index: attribute.valueSpanStart,
        deleteCount: raw.length,
        insert: `"${value.replace(/"/g, "&quot;")} ${className}"`,
      };
    }
  }
  return { html: applyEdits(html, [edit]), edits: [edit] };
}
