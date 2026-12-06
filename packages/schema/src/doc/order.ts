/**
 * Position of a stored entry of an ordered shared list: its numeric `order` field (fractional, so
 * moving an entry rewrites only that field), or its index in the stored list when it has none.
 */
export function storedOrder(entry: unknown, index: number): number {
  if (typeof entry === "object" && entry !== null && "order" in entry) {
    const order: unknown = entry.order;
    if (typeof order === "number" && Number.isFinite(order)) return order;
  }
  return index;
}

/** Stored entries in display order: by `order`, then by stored position. */
export function sortByStoredOrder<T>(entries: readonly T[]): T[] {
  return entries
    .map((entry, index) => ({ entry, index, order: storedOrder(entry, index) }))
    .sort((a, b) => a.order - b.order || a.index - b.index)
    .map(({ entry }) => entry);
}
