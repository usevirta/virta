import { ValidationError } from "../errors";
import { applyEdits } from "./edits";
import { setVidEdit } from "./normalize";
import { collectVidElements } from "./parse";
import { reconcileVids } from "./reconcile";

export const MAX_SOURCE_CHARS = 512 * 1024;

export function invalidSource(message: string): ValidationError {
  return new ValidationError([{ path: ["sources"], code: "invalid_source", message }], message);
}

/** A rewrite can reuse a previous element's vid. The normalizer assigns new ones. */
export function reconcilePageHtml(
  previous: string,
  next: string,
  generated: readonly string[] = [],
) {
  const oldElements = collectVidElements(previous);
  const elements = collectVidElements(next);
  // Reconciliation compares ancestry paths. Bound their combined size on both versions.
  for (const tree of [oldElements, elements]) {
    if (tree.reduce((count, element) => count + element.depth + 1, 0) > MAX_SOURCE_CHARS)
      throw invalidSource("HTML structure too large to reconcile");
  }
  const known = new Set(oldElements.map((element) => element.attribute?.value));
  for (const vid of generated) known.add(vid);
  const edits = elements.flatMap((element) => {
    if (!element.attribute || known.has(element.attribute.value)) return [];
    if (!element.editable) throw invalidSource("Cannot replace a vid on a malformed tag");
    const edit = setVidEdit(element, "invalid");
    return edit ? [edit] : [];
  });
  return reconcileVids(
    previous,
    applyEdits(
      next,
      edits.sort((a, b) => a.index - b.index),
    ),
    { keepValidVids: generated.length > 0 },
  );
}
