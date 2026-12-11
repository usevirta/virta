import { newVid, VID_LENGTH } from "../doc/ids";
import { applyEdits } from "./edits";
import { collectVidElements, VID_ATTRIBUTE } from "./parse";
import type { TextEdit } from "./edits";
import type { VidElement } from "./parse";

const VID_PATTERN = new RegExp(`^[0-9a-z]{${VID_LENGTH}}$`);
const VID_IN_TEXT = new RegExp(
  `${VID_ATTRIBUTE}\\s*=\\s*["']?([0-9a-z]{${VID_LENGTH}})(?![0-9a-z])`,
  "gi",
);
const MAX_GENERATION_ATTEMPTS = 1000;

export interface NormalizeVidsOptions {
  /** Vid generator, injectable for deterministic tests. Defaults to `newVid`. */
  generateVid?: () => string;
}

export interface NormalizeVidsResult {
  html: string;
  /** Minimal edits against the input, sorted and non-overlapping: `applyEdits(input, edits) === html`. */
  edits: TextEdit[];
}

/** Every vid written as a `data-vid` value anywhere in the text, comments and templates included. */
export function vidsInText(html: string): Set<string> {
  const vids = new Set<string>();
  for (const match of html.matchAll(VID_IN_TEXT)) vids.add(match[1]!.toLowerCase());
  return vids;
}

export function isValidVid(value: string): boolean {
  return VID_PATTERN.test(value);
}

function currentVid(element: VidElement): string | null {
  const value = element.attribute?.value;
  return value !== undefined && isValidVid(value) ? value : null;
}

/** Length of the common prefix and suffix of two strings, never overlapping in either. */
function commonEnds(a: string, b: string): { prefix: number; suffix: number } {
  const max = Math.min(a.length, b.length);
  let prefix = 0;
  while (prefix < max && a.charCodeAt(prefix) === b.charCodeAt(prefix)) prefix++;
  let suffix = 0;
  while (
    suffix < max - prefix &&
    a.charCodeAt(a.length - 1 - suffix) === b.charCodeAt(b.length - 1 - suffix)
  )
    suffix++;
  return { prefix, suffix };
}

interface Previous {
  html: string;
  /** Length of the text shared verbatim at the start and end of both versions. */
  prefix: number;
  suffix: number;
  elements: VidElement[];
  /** First element in the previous version carrying each vid. */
  byVid: Map<string, VidElement>;
}

function loadPrevious(html: string, previousHtml: string): Previous {
  const elements = collectVidElements(previousHtml);
  const byVid = new Map<string, VidElement>();
  for (const element of elements) {
    const vid = currentVid(element);
    if (vid !== null && !byVid.has(vid)) byVid.set(vid, element);
  }
  return { html: previousHtml, ...commonEnds(html, previousHtml), elements, byVid };
}

/**
 * Picks which of several elements sharing a vid keeps it.
 *
 * 1. Text anchoring: an element whose start tag lies in the text shared verbatim with the
 *    previous version (common prefix, or common suffix shifted by the length change) and maps
 *    onto the previous element with that vid is the original. This settles the usual case: the
 *    normalizer runs after each typing pause, so one region changed (e.g. a paste).
 * 2. Structural score against the previous element: same tag, same parent vid, same
 *    neighbouring sibling vids, same sibling index. Covers wholesale rewrites and reformatting.
 * 3. Ties, or no previous version holding the vid: first in document order.
 */
function pickKeeper(
  html: string,
  vid: string,
  candidates: readonly number[],
  elements: readonly VidElement[],
  assigned: readonly (string | null)[],
  previous: Previous | null,
): number {
  // An element that cannot be edited keeps its vid whatever the history says.
  const locked = candidates.find((index) => !elements[index]!.editable);
  if (locked !== undefined) return locked;
  const first = candidates[0]!;
  const original = previous?.byVid.get(vid);
  if (!previous || !original) return first;

  const { prefix, suffix } = previous;
  const shift = html.length - previous.html.length;
  for (const index of candidates) {
    const element = elements[index]!;
    if (element.end <= prefix && element.start === original.start) return index;
    if (element.start >= html.length - suffix && element.start - shift === original.start)
      return index;
  }

  const vidOf = (
    list: readonly VidElement[],
    index: number,
    final: readonly (string | null)[] | null,
  ) => {
    if (index === -1) return null;
    return final ? (final[index] ?? currentVid(list[index]!)) : currentVid(list[index]!);
  };
  const originalParent = vidOf(previous.elements, original.parent, null);
  const originalBefore = vidOf(previous.elements, original.previousSibling, null);
  const originalAfter = vidOf(previous.elements, original.nextSibling, null);

  let best = first;
  let bestScore = -1;
  for (const index of candidates) {
    const element = elements[index]!;
    let score = 0;
    if (element.tagName === original.tagName) score += 4;
    if (vidOf(elements, element.parent, assigned) === originalParent) score += 4;
    const before = vidOf(elements, element.previousSibling, assigned);
    const after = vidOf(elements, element.nextSibling, assigned);
    if (before !== vid && before === originalBefore) score += 2;
    if (after !== vid && after === originalAfter) score += 2;
    if (element.siblingIndex === original.siblingIndex) score += 1;
    if (score > bestScore) {
      best = index;
      bestScore = score;
    }
  }
  return best;
}

/**
 * The minimal edit giving an editable element the vid `vid`: insert the attribute right after the
 * tag name, add a missing `=` part, or replace only the value span. Null when it already has it.
 */
export function setVidEdit(element: VidElement, vid: string): TextEdit | null {
  const attribute = element.attribute;
  if (attribute === null) {
    return { index: element.nameEnd, deleteCount: 0, insert: ` ${VID_ATTRIBUTE}="${vid}"` };
  }
  if (attribute.value === vid) return null;
  if (attribute.valueStart === null || attribute.valueEnd === null) {
    return { index: attribute.nameEnd, deleteCount: 0, insert: `="${vid}"` };
  }
  return {
    index: attribute.valueStart,
    deleteCount: attribute.valueEnd - attribute.valueStart,
    insert: vid,
  };
}

/**
 * Ensures every element of a page's `html` (body content) carries a unique, valid `data-vid`.
 *
 * Existing valid vids are kept wherever the element moved to. Missing vids are inserted right
 * after the tag name; invalid values (wrong length, alphabet or empty) have only their value
 * replaced. When a vid appears more than once, the element that already held it in
 * `previousHtml` keeps it (see `pickKeeper`) and the copies get new vids. New vids never reuse
 * one present in `html` or `previousHtml`, so stale references cannot attach to new elements.
 * Never throws on malformed markup; the output is a fixed point (normalizing it yields no edits).
 *
 * Edits never change how the markup tokenizes: a vid only ever replaces a value span or is
 * inserted where an attribute or value may start. If a safe minimal edit is not possible for an
 * element (its start tag cannot be re-tokenized in agreement with the parser), that element is
 * left untouched: its vid, if valid, is kept and wins any duplicate group.
 */
export function normalizeVids(
  html: string,
  previousHtml?: string,
  options: NormalizeVidsOptions = {},
): NormalizeVidsResult {
  const generate = options.generateVid ?? newVid;
  const elements = collectVidElements(html);
  const assigned: (string | null)[] = elements.map(() => null);
  const groups = new Map<string, number[]>();
  elements.forEach((element, index) => {
    const vid = currentVid(element);
    if (vid === null) return;
    const group = groups.get(vid);
    if (group) group.push(index);
    else groups.set(vid, [index]);
  });

  const used = new Set<string>(groups.keys());
  let reservedFromPrevious = false;
  const nextVid = (): string => {
    if (!reservedFromPrevious && previousHtml !== undefined) {
      for (const vid of vidsInText(previousHtml)) used.add(vid);
      reservedFromPrevious = true;
    }
    for (let attempt = 0; attempt < MAX_GENERATION_ATTEMPTS; attempt++) {
      const vid = generate();
      if (!isValidVid(vid))
        throw new Error(`Vid generator returned an invalid vid: ${JSON.stringify(vid)}`);
      if (!used.has(vid)) {
        used.add(vid);
        return vid;
      }
    }
    throw new Error("Vid generator keeps returning vids already in use");
  };

  const duplicates: [string, number[]][] = [];
  for (const [vid, members] of groups) {
    if (members.length === 1) assigned[members[0]!] = vid;
    else duplicates.push([vid, members]);
  }

  if (duplicates.length > 0) {
    // Outer elements first, so a pasted subtree's children compare against their new parent vid.
    const minDepth = new Map(
      duplicates.map(([vid, members]) => [
        vid,
        members.reduce((min, i) => Math.min(min, elements[i]!.depth), Infinity),
      ]),
    );
    duplicates.sort((a, b) => minDepth.get(a[0])! - minDepth.get(b[0])! || a[1][0]! - b[1][0]!);
    const previous = previousHtml === undefined ? null : loadPrevious(html, previousHtml);
    for (const [vid, members] of duplicates) {
      const keeper = pickKeeper(html, vid, members, elements, assigned, previous);
      for (const index of members) assigned[index] = index === keeper ? vid : nextVid();
    }
  }

  const edits: TextEdit[] = [];
  elements.forEach((element, index) => {
    if (!element.editable) return;
    const edit = setVidEdit(element, assigned[index] ?? nextVid());
    if (edit) edits.push(edit);
  });
  edits.sort((a, b) => a.index - b.index);

  return { html: applyEdits(html, edits), edits };
}
