import { orderKeyOf, stableOrderKeys, transact } from "@virta/schema";
import { zTag } from "@virta/schema/ops";
import * as Y from "yjs";
import type { Component, ComponentId, VariantAxis } from "@virta/schema";

/*
 * The library page (07 · Library page): every component of a library in all its variant
 * combinations, grouped by category. It is generated from the components on every read, so it
 * follows each change of a master; the only thing stored is the order set by hand, which wins
 * over the generated one.
 */

/** A section shows at most this many combinations; the rest is counted, not rendered. */
export const MAX_LIBRARY_CELLS = 96;

const PAGE_ORDER_KEY = "pageOrder";

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

/** Every combination of the variant axes' values (axes without a name or values are skipped). */
export function allVariantCombos(
  variants: readonly VariantAxis[],
  max = MAX_LIBRARY_CELLS,
  offset = 0,
): { combos: Record<string, string>[]; total: number } {
  const axes = variants.filter((axis) => axis.name !== "" && axis.values.length > 0);
  const total = axes.reduce((count, axis) => count * axis.values.length, 1);
  const combos: Record<string, string>[] = [];
  const count = Math.min(total - offset, max);
  for (let index = 0; index < count; index++) {
    // The index read in mixed radix, the last axis changing fastest (as the editor preview).
    const combo: Record<string, string> = Object.create(null) as Record<string, string>;
    let rest = index + offset;
    for (let axis = axes.length - 1; axis >= 0; axis--) {
      const { name, values } = axes[axis]!;
      combo[name] = values[rest % values.length]!;
      rest = Math.floor(rest / values.length);
    }
    combos.push(Object.fromEntries(axes.map(({ name }) => [name, combo[name]!])));
  }
  return { combos, total };
}

export type LibrarySection = {
  component: Component;
  /** The combinations rendered, at most `MAX_LIBRARY_CELLS`. */
  combos: Record<string, string>[];
  /** How many combinations the axes make. */
  total: number;
};

export type LibraryCategory = {
  /** null: components without a category, listed last. */
  category: string | null;
  sections: LibrarySection[];
};

/**
 * The page: categories by name (uncategorized last); inside each, the components with a stored
 * order key by that key, then the others by name, so a component added later goes to the end of
 * its category and a hand-made order survives every regeneration.
 */
export function libraryLayout(
  components: readonly Component[],
  order: Readonly<Record<string, string>>,
): LibraryCategory[] {
  const byCategory = new Map<string | null, Component[]>();
  for (const component of components) {
    const category = component.category?.trim() || null;
    byCategory.set(category, [...(byCategory.get(category) ?? []), component]);
  }
  const generated = (a: Component, b: Component) =>
    collator.compare(a.name, b.name) || collator.compare(a.tag, b.tag) || a.id.localeCompare(b.id);
  return [...byCategory.entries()]
    .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : collator.compare(a, b)))
    .map(([category, list]) => ({
      category,
      sections: list
        .sort((a, b) => {
          const keyA = order[a.id] ?? "";
          const keyB = order[b.id] ?? "";
          if (keyA !== "" && keyB !== "")
            return keyA < keyB ? -1 : keyA > keyB ? 1 : generated(a, b);
          if (keyA !== "" || keyB !== "") return keyA !== "" ? -1 : 1;
          return generated(a, b);
        })
        .map((component) => ({ component, ...allVariantCombos(component.variants ?? []) })),
    }));
}

/**
 * The root map of a library's content (`LibraryContent`): `project.library.y` for the project
 * library, the root of a global library's doc for the others. The order helpers below work on
 * either.
 */
export type LibraryMap = Y.Map<unknown>;

function pageOrderMap(library: LibraryMap): Y.Map<unknown> | undefined {
  const map = library.get(PAGE_ORDER_KEY);
  return map instanceof Y.Map ? map : undefined;
}

/** Ids of the library's components, to prune the order of deleted ones. */
function componentIds(library: LibraryMap): Set<string> {
  const components = library.get("components");
  return new Set(components instanceof Y.Map ? components.keys() : []);
}

/** The stored order keys by component id; bad keys from peers read as none. */
export function readPageOrder(library: LibraryMap): Record<string, string> {
  const map = pageOrderMap(library);
  if (!map) return {};
  const order: Record<string, string> = {};
  for (const [id, key] of map.entries()) {
    const valid = orderKeyOf(key);
    if (valid !== "") order[id] = valid;
  }
  return order;
}

/**
 * Moves a component of a category to `to` in the category's list `ids` (the page order): order
 * keys are written for that list only, and only where they change, so a peer's concurrent move
 * of another component survives; keys of deleted components go at the same time. One undoable
 * user transaction.
 */
export function moveLibraryComponent(
  library: LibraryMap,
  ids: readonly ComponentId[],
  from: number,
  to: number,
): boolean {
  const doc = library.doc;
  if (!doc) return false;
  if (from === to || from < 0 || to < 0 || from >= ids.length || to >= ids.length) return false;
  const next = [...ids];
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved!);
  const stored = readPageOrder(library);
  const existing = Object.fromEntries(
    ids.flatMap((id) => (stored[id] === undefined ? [] : [[id, stored[id]]])),
  );
  const keys = stableOrderKeys(next, existing, zTag(doc));
  transact(doc, "user", () => {
    let map = pageOrderMap(library);
    if (!map) {
      map = new Y.Map();
      library.set(PAGE_ORDER_KEY, map);
    }
    next.forEach((id, index) => {
      const key = keys[index]!;
      if (map.get(id) !== key) map.set(id, key);
    });
    const alive = componentIds(library);
    for (const id of [...map.keys()]) if (!alive.has(id)) map.delete(id);
  });
  return true;
}

/**
 * "Regenerate": drops the order set by hand, back to the generated one. Only the keys there at
 * the click go, so a peer's move made meanwhile survives.
 */
export function resetLibraryOrder(library: LibraryMap): boolean {
  const map = pageOrderMap(library);
  const doc = library.doc;
  if (!map || !doc || map.size === 0) return false;
  const keys = [...map.keys()];
  transact(doc, "user", () => {
    for (const key of keys) map.delete(key);
  });
  return true;
}
