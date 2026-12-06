/**
 * Slot assignment for light DOM expansion, generic over the node type so the DOM engine and the
 * HTML (parse5) expansion share the exact same rules:
 *
 * - an element child with `slot="name"` goes to the template slot with that name (`slot=""` is
 *   the default slot); a name with no matching slot leaves the child unassigned;
 * - every other child (elements without `slot`, text, comments) goes to the default slot
 *   (`<slot>` without a name), or stays unassigned when the template has none;
 * - a slot shows its assigned children when at least one is an element or non-blank text,
 *   otherwise its fallback content. Unlike native shadow DOM, the formatting whitespace around
 *   named slot children therefore never hides the default slot fallback.
 */
export interface SlotNodeAdapter<N> {
  /** The `slot` attribute of an element; `null` for other nodes and elements without one. */
  slotAttribute(node: N): string | null;
  /** Whether the node is an element or text with non-whitespace characters. */
  hasContent(node: N): boolean;
}

export interface SlotAssignment<N> {
  /** Children per slot name, in document order. Only slots with content are present. */
  assigned: Map<string, N[]>;
  /** Children no slot shows: unknown slot names, or blank-only content of a slot using fallback. */
  unassigned: N[];
}

export const DEFAULT_SLOT = "";

export function assignSlots<N>(
  children: readonly N[],
  slotNames: readonly string[],
  adapter: SlotNodeAdapter<N>,
): SlotAssignment<N> {
  const names = new Set(slotNames);
  const byName = new Map<string, N[]>();
  const unassigned: N[] = [];
  for (const child of children) {
    const name = adapter.slotAttribute(child) ?? DEFAULT_SLOT;
    if (!names.has(name)) {
      unassigned.push(child);
      continue;
    }
    const list = byName.get(name);
    if (list) list.push(child);
    else byName.set(name, [child]);
  }
  const assigned = new Map<string, N[]>();
  for (const [name, nodes] of byName) {
    if (nodes.some((node) => adapter.hasContent(node))) assigned.set(name, nodes);
    else unassigned.push(...nodes);
  }
  return { assigned, unassigned };
}

/** Whitespace as the HTML parser defines it (space, tab, LF, FF, CR). */
export function isBlankText(text: string): boolean {
  return /^[ \t\n\f\r]*$/.test(text);
}
