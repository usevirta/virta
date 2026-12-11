import { applyEdits } from "./edits";
import { isValidVid, normalizeVids, setVidEdit, vidsInText } from "./normalize";
import { collectVidElements } from "./parse";
import type { TextEdit } from "./edits";
import type { NormalizeVidsOptions } from "./normalize";
import type { VidElement } from "./parse";

/*
 * Reconciliation after a wholesale rewrite (04 · vid): when new markup replaces the page without
 * keeping its vids, elements of the new version are matched to elements of the old one whose vid
 * disappeared, and inherit it. Candidates are scored on the same `id` attribute, same tag and
 * text (own text, or the text of the subtree for containers), tree position and class overlap;
 * pairs above a threshold are assigned greedily, best first, one to one. A second pass lets a
 * container whose text changed follow its children. Everything is deterministic: same inputs,
 * same vids.
 */

/** Same non-empty `id` attribute: strongest evidence, survives tag and class changes. */
const ID_SCORE = 10;
const TAG_SCORE = 2;
/** Same non-empty own text (whitespace collapsed); for containers, same subtree text. */
const TEXT_SCORE = 6;
/** Both have text and it differs: position and classes alone must not hand the vid over. */
const TEXT_MISMATCH_SCORE = -4;
/** Times the share of an element's matched children that came from one old element. */
const CHILDREN_SCORE = 6;
/** Longest subtree text compared, and descendants read to build it. */
const MAX_SUBTREE_TEXT = 200;
const MAX_SUBTREE_SCAN = 64;
/** Same path from the root (tag and sibling index at every level); a shared prefix scores less. */
const PATH_SCORE = 4;
/** Times the Jaccard overlap of the class lists. */
const CLASS_SCORE = 3;
/**
 * Lowest score that inherits a vid. Same tag at the same position is enough (a rewrite with the
 * same structure keeps every vid); same tag nearby needs text, classes or an id on top.
 */
export const RECONCILE_THRESHOLD = 6;
/**
 * Bucket entries compared on each side of an element's rank, so repeated markup (hundreds of the
 * same list item) stays linear instead of quadratic.
 */
const BUCKET_WINDOW = 16;

export interface ReconcileVidsOptions extends NormalizeVidsOptions {
  /**
   * Keep the vid of an element that already carries a valid vid found once in `newHtml`, even
   * when `oldHtml` does not have it: it is never replaced by an inherited one. Use it when the new
   * markup may bring back elements with their own vids (undo, uncommenting, pasting a cut block).
   */
  keepValidVids?: boolean;
}

export interface VidMatch {
  /** The old vid the new element inherited. */
  vid: string;
  score: number;
}

export interface ReconcileVidsResult {
  html: string;
  /** Minimal edits against `newHtml`, sorted and non-overlapping: `applyEdits(newHtml, edits) === html`. */
  edits: TextEdit[];
  /** Inherited vids, in document order of the new elements. */
  matches: VidMatch[];
  /** Vids of `oldHtml` absent from the result, in old document order. */
  unmatchedOldVids: string[];
}

interface Entry {
  element: VidElement;
  /** Index in the element list. */
  index: number;
  path: string[];
  classes: ReadonlySet<string>;
  /** Own text and the text of the first descendants, for elements without own text. */
  subtreeText: string;
}

function validVid(element: VidElement): string | null {
  const value = element.attribute?.value;
  return value !== undefined && isValidVid(value) ? value : null;
}

/** Per element, the `tag:siblingIndex` segments from the root down to it. */
function paths(elements: readonly VidElement[]): string[][] {
  const result: string[][] = [];
  for (const element of elements) {
    const parent = element.parent === -1 ? [] : result[element.parent]!;
    result.push([...parent, `${element.tagName}:${element.siblingIndex}`]);
  }
  return result;
}

/** Per element, its own text followed by its descendants' (document order), bounded. */
function subtreeTexts(elements: readonly VidElement[]): string[] {
  return elements.map((element, index) => {
    let text = element.ownText;
    for (
      let i = index + 1, scanned = 0;
      i < elements.length && elements[i]!.depth > element.depth && scanned < MAX_SUBTREE_SCAN;
      i++, scanned++
    ) {
      const own = elements[i]!.ownText;
      if (own) text = text ? `${text} ${own}` : own;
      if (text.length >= MAX_SUBTREE_TEXT) break;
    }
    return text.slice(0, MAX_SUBTREE_TEXT);
  });
}

function textScore(a: string, b: string): number {
  if (a === "" || b === "") return 0;
  return a === b ? TEXT_SCORE : TEXT_MISMATCH_SCORE;
}

function pathSimilarity(a: readonly string[], b: readonly string[]): number {
  const max = Math.max(a.length, b.length);
  let shared = 0;
  while (shared < a.length && shared < b.length && a[shared] === b[shared]) shared++;
  return max === 0 ? 1 : shared / max;
}

function classOverlap(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let shared = 0;
  for (const name of a) if (b.has(name)) shared++;
  return shared / (a.size + b.size - shared);
}

function score(next: Entry, old: Entry): number {
  const a = next.element;
  const b = old.element;
  // Two different explicit ids name two different elements.
  if (a.idAttribute !== null && b.idAttribute !== null && a.idAttribute !== b.idAttribute)
    return -Infinity;
  const sameId = a.idAttribute !== null && a.idAttribute === b.idAttribute;
  if (a.tagName !== b.tagName && !sameId) return -Infinity;
  let total = 0;
  if (sameId) total += ID_SCORE;
  if (a.tagName === b.tagName) total += TAG_SCORE;
  total +=
    a.ownText !== "" || b.ownText !== ""
      ? textScore(a.ownText, b.ownText)
      : textScore(next.subtreeText, old.subtreeText);
  total += PATH_SCORE * pathSimilarity(next.path, old.path);
  total += CLASS_SCORE * classOverlap(next.classes, old.classes);
  return total;
}

type Key = (entry: Entry) => string | null;

const KEYS: readonly Key[] = [
  (entry) => entry.element.idAttribute,
  (entry) =>
    entry.element.ownText ? `${entry.element.tagName}\u0000${entry.element.ownText}` : null,
  (entry) =>
    !entry.element.ownText && entry.subtreeText
      ? `${entry.element.tagName}\u0001${entry.subtreeText}`
      : null,
  (entry) => `${entry.element.tagName}\u0000${entry.path.join("/")}`,
  (entry) =>
    entry.classes.size > 0
      ? `${entry.element.tagName}\u0000${[...entry.classes].sort().join(" ")}`
      : null,
];

function bucketsOf(entries: readonly Entry[], key: Key): Map<string, Entry[]> {
  const buckets = new Map<string, Entry[]>();
  for (const entry of entries) {
    const value = key(entry);
    if (value === null) continue;
    const bucket = buckets.get(value);
    if (bucket) bucket.push(entry);
    else buckets.set(value, [entry]);
  }
  return buckets;
}

/**
 * Gives elements of `newHtml` the vids of the `oldHtml` elements they replace (04 · vid), then
 * normalizes: unmatched elements get fresh vids, never one of `oldHtml`, so a reference to a
 * removed element cannot attach to an unrelated new one.
 *
 * Candidates on the new side are editable elements without a valid vid or with a vid `oldHtml`
 * does not have (unless `keepValidVids`); on the old side, elements whose vid `newHtml` no longer
 * has anywhere, not even as text (inside `<template>` or a comment, it may come back). Elements
 * that kept their vid are left alone.
 */
export function reconcileVids(
  oldHtml: string,
  newHtml: string,
  { keepValidVids = false, ...options }: ReconcileVidsOptions = {},
): ReconcileVidsResult {
  const oldElements = collectVidElements(oldHtml);
  const newElements = collectVidElements(newHtml);
  const newVidCounts = new Map<string, number>();
  for (const element of newElements) {
    const vid = validVid(element);
    if (vid !== null) newVidCounts.set(vid, (newVidCounts.get(vid) ?? 0) + 1);
  }
  const reserved = vidsInText(newHtml);

  const entry = (
    element: VidElement,
    index: number,
    allPaths: string[][],
    texts: string[],
  ): Entry => ({
    element,
    index,
    path: allPaths[index]!,
    classes: new Set(element.classNames),
    subtreeText: texts[index]!,
  });
  const oldPaths = paths(oldElements);
  const newPaths = paths(newElements);
  const oldTexts = subtreeTexts(oldElements);
  const newTexts = subtreeTexts(newElements);
  const oldVids = new Set<string>();
  const oldIndexByVid = new Map<string, number>();
  const lostByIndex = new Map<number, Entry>();
  const lostVids: string[] = [];
  oldElements.forEach((element, index) => {
    const vid = validVid(element);
    if (vid === null || oldVids.has(vid)) return;
    oldVids.add(vid);
    oldIndexByVid.set(vid, index);
    if (newVidCounts.has(vid)) return;
    lostVids.push(vid);
    if (!reserved.has(vid)) lostByIndex.set(index, entry(element, index, oldPaths, oldTexts));
  });
  const lost = [...lostByIndex.values()];
  const candidates: Entry[] = [];
  newElements.forEach((element, index) => {
    const vid = validVid(element);
    if (!element.editable || (vid !== null && oldVids.has(vid))) return;
    if (keepValidVids && vid !== null && newVidCounts.get(vid) === 1) return;
    candidates.push(entry(element, index, newPaths, newTexts));
  });

  const pairs: { next: Entry; old: Entry; score: number }[] = [];
  if (lost.length > 0 && candidates.length > 0) {
    const seen = new Set<number>();
    const width = oldElements.length;
    for (const key of KEYS) {
      const oldBuckets = bucketsOf(lost, key);
      for (const [value, newBucket] of bucketsOf(candidates, key)) {
        const oldBucket = oldBuckets.get(value);
        if (!oldBucket) continue;
        newBucket.forEach((next, rank) => {
          const from = Math.max(0, rank - BUCKET_WINDOW);
          const to = Math.min(oldBucket.length, rank + BUCKET_WINDOW + 1);
          for (let i = from; i < to; i++) {
            const old = oldBucket[i]!;
            const id = next.index * width + old.index;
            if (seen.has(id)) continue;
            seen.add(id);
            const value = score(next, old);
            if (value >= RECONCILE_THRESHOLD) pairs.push({ next, old, score: value });
          }
        });
      }
    }
  }
  pairs.sort(
    (a, b) => b.score - a.score || a.next.index - b.next.index || a.old.index - b.old.index,
  );

  const inherited = new Map<number, { old: number; match: VidMatch }>();
  const taken = new Set<number>();
  const assign = (next: Entry, old: Entry, value: number) => {
    taken.add(old.index);
    inherited.set(next.index, {
      old: old.index,
      match: { vid: validVid(old.element)!, score: value },
    });
  };
  for (const pair of pairs) {
    if (inherited.has(pair.next.index) || taken.has(pair.old.index)) continue;
    assign(pair.next, pair.old, pair.score);
  }

  // Containers follow their content: an unmatched element whose children came from one old
  // element inherits it when that tips the score. Children first (reverse document order).
  const children = new Map<number, number[]>();
  newElements.forEach((element, index) => {
    const list = children.get(element.parent);
    if (list) list.push(index);
    else children.set(element.parent, [index]);
  });
  const oldIndexOf = (index: number): number | undefined => {
    const match = inherited.get(index);
    if (match) return match.old;
    const vid = validVid(newElements[index]!);
    return vid === null ? undefined : oldIndexByVid.get(vid);
  };
  for (let c = candidates.length - 1; c >= 0; c--) {
    const next = candidates[c]!;
    const kids = children.get(next.index);
    if (inherited.has(next.index) || !kids) continue;
    const votes = new Map<number, number>();
    let matchedKids = 0;
    for (const kid of kids) {
      const old = oldIndexOf(kid);
      if (old === undefined) continue;
      matchedKids++;
      const parent = oldElements[old]!.parent;
      if (parent !== -1) votes.set(parent, (votes.get(parent) ?? 0) + 1);
    }
    let best: { old: Entry; score: number } | null = null;
    for (const [parent, count] of [...votes].sort((a, b) => a[0] - b[0])) {
      const old = lostByIndex.get(parent);
      if (!old || taken.has(parent)) continue;
      const value = score(next, old) + (CHILDREN_SCORE * count) / matchedKids;
      if (value >= RECONCILE_THRESHOLD && (best === null || value > best.score))
        best = { old, score: value };
    }
    if (best) assign(next, best.old, best.score);
  }

  const inheritEdits: TextEdit[] = [];
  const matches: VidMatch[] = [];
  for (const [index, { match }] of [...inherited].sort((a, b) => a[0] - b[0])) {
    matches.push(match);
    const edit = setVidEdit(newElements[index]!, match.vid);
    if (edit) inheritEdits.push(edit);
  }
  const intermediate = applyEdits(newHtml, inheritEdits);
  const normalized = normalizeVids(intermediate, oldHtml, options);

  // Both edit lists touch different start tags: shift the normalizer's back onto `newHtml`.
  const edits = [...inheritEdits];
  let cursor = 0;
  let shift = 0;
  for (const edit of normalized.edits) {
    while (cursor < inheritEdits.length) {
      const inherit = inheritEdits[cursor]!;
      const at = inherit.index + shift;
      if (at >= edit.index) break;
      shift += inherit.insert.length - inherit.deleteCount;
      cursor++;
    }
    edits.push({ ...edit, index: edit.index - shift });
  }
  edits.sort((a, b) => a.index - b.index);

  const kept = new Set(matches.map((match) => match.vid));
  return {
    html: normalized.html,
    edits,
    matches,
    unmatchedOldVids: lostVids.filter((vid) => !kept.has(vid)),
  };
}
