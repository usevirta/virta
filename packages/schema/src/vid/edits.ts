/**
 * A single text change expressed against the original string: delete `deleteCount`
 * UTF-16 code units at `index`, then insert `insert` there. Indices match `Y.Text` positions.
 */
export interface TextEdit {
  index: number;
  deleteCount: number;
  insert: string;
}

/**
 * Applies edits that are sorted by `index`, non-overlapping and expressed against `text`.
 * On a `Y.Text`, apply them back to front so every index stays valid.
 */
export function applyEdits(text: string, edits: readonly TextEdit[]): string {
  const parts: string[] = [];
  let cursor = 0;
  for (const edit of edits) {
    parts.push(text.slice(cursor, edit.index), edit.insert);
    cursor = edit.index + edit.deleteCount;
  }
  parts.push(text.slice(cursor));
  return parts.join("");
}
