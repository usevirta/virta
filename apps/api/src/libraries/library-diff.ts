import { type LibraryState, type Entry, type TokenEntryType } from "@virta/schema/library-state";
export { libraryState, type LibraryState } from "@virta/schema/library-state";
export const LIBRARY_CHANGES = ["added", "changed", "removed"] as const;
export type LibraryChangeKind = (typeof LIBRARY_CHANGES)[number];

/** One component or token of a library that differs between two states. */
export type LibraryChange =
  | {
      kind: "component";
      change: LibraryChangeKind;
      id: string;
      name: string;
      tag: string;
    }
  | {
      kind: "token";
      change: LibraryChangeKind;
      /** `variable`, `textStyle`, `effectStyle` or `gridStyle`. */
      type: TokenEntryType;
      id: string;
      name: string;
    };

function diffEntries(
  before: ReadonlyMap<string, Entry>,
  after: ReadonlyMap<string, Entry>,
): { id: string; change: LibraryChangeKind; entry: Entry }[] {
  const out: { id: string; change: LibraryChangeKind; entry: Entry }[] = [];
  for (const [id, entry] of after) {
    const previous = before.get(id);
    if (!previous) out.push({ id, change: "added", entry });
    else if (previous.content !== entry.content) out.push({ id, change: "changed", entry });
  }
  for (const [id, entry] of before) {
    if (!after.has(id)) out.push({ id, change: "removed", entry });
  }
  return out;
}

const ORDER: Record<LibraryChangeKind, number> = { added: 0, changed: 1, removed: 2 };

/**
 * Components and tokens added, changed and removed from `before` (the latest published version,
 * or nothing before the first publish) to `after` (the draft): components first, then tokens,
 * each by change and then by name.
 */
export function diffLibrary(before: LibraryState | null, after: LibraryState): LibraryChange[] {
  const empty: LibraryState = { components: new Map(), tokens: new Map() };
  const base = before ?? empty;
  const byChange = <T extends { change: LibraryChangeKind; name: string }>(list: T[]) =>
    list.sort((a, b) => ORDER[a.change] - ORDER[b.change] || a.name.localeCompare(b.name));
  const components = byChange(
    diffEntries(base.components, after.components).map(({ id, change, entry }): LibraryChange => ({
      kind: "component",
      change,
      id,
      name: entry.name,
      tag: entry.tag ?? "",
    })),
  );
  const tokens = byChange(
    diffEntries(base.tokens, after.tokens).map(({ id, change, entry }): LibraryChange => ({
      kind: "token",
      change,
      type: entry.type ?? "variable",
      id,
      name: entry.name,
    })),
  );
  return [...components, ...tokens];
}
