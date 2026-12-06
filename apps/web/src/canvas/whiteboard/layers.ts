/** A run of consecutive whiteboard nodes drawn in one SVG, or one node drawn as HTML (a frame). */
export type LayerGroup<E> =
  { kind: "svg"; key: string; entries: E[] } | { kind: "html"; key: string; entry: E };

/**
 * Splits nodes in z-order (first = bottom) into layer groups, keeping that order: each run of
 * whiteboard nodes becomes one SVG group, and every other node (a frame with its live iframe)
 * stands alone between them. A sticky stacked between two frames therefore paints above the lower
 * frame and below the upper one (03 · Node types: SVG layers below and above frames).
 */
export function splitLayers<E extends { id: string }>(
  entries: readonly E[],
  inSvg: (entry: E) => boolean,
): LayerGroup<E>[] {
  const groups: LayerGroup<E>[] = [];
  for (const entry of entries) {
    if (!inSvg(entry)) {
      groups.push({ kind: "html", key: entry.id, entry });
      continue;
    }
    const last = groups.at(-1);
    if (last?.kind === "svg") last.entries.push(entry);
    else groups.push({ kind: "svg", key: `svg:${entry.id}`, entries: [entry] });
  }
  return groups;
}
