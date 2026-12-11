import type { Component } from "@virta/schema";

/*
 * What the components panel lists (M5-06): the components of each library the project sees,
 * grouped by library then category, filtered by a search. Only the project library exists so
 * far; linked libraries (M5-12) and external tags (M5-15) come in as more libraries.
 */

export type LibraryScope = "project" | "linked" | "external";

export type PanelLibrary = {
  id: string;
  /** Shown name, already translated for the project library. */
  name: string;
  scope: LibraryScope;
  components: readonly Component[];
};

export type CategoryGroup = {
  /** null: components without a category, listed last. */
  category: string | null;
  components: Component[];
};

export type LibraryGroup = { library: PanelLibrary; categories: CategoryGroup[] };

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

/** A component matches when every word of the query is in its name, tag, category or description. */
export function matches(component: Component, query: string): boolean {
  const words = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== "");
  if (words.length === 0) return true;
  const haystack = [
    component.name,
    component.tag,
    component.category ?? "",
    component.description ?? "",
  ]
    .join(" ")
    .toLowerCase();
  return words.every((word) => haystack.includes(word));
}

/**
 * The libraries with their matching components by category (named categories in order, then the
 * uncategorized), components by name. While searching, libraries without a match are left out;
 * otherwise every library shows, empty or not.
 */
export function groupComponents(libraries: readonly PanelLibrary[], query: string): LibraryGroup[] {
  const searching = query.trim() !== "";
  const groups: LibraryGroup[] = [];
  for (const library of libraries) {
    const byCategory = new Map<string | null, Component[]>();
    for (const component of library.components) {
      if (!matches(component, query)) continue;
      const category = component.category?.trim() || null;
      const list = byCategory.get(category) ?? [];
      list.push(component);
      byCategory.set(category, list);
    }
    if (searching && byCategory.size === 0) continue;
    const categories = [...byCategory.entries()]
      .sort(([a], [b]) => (a === null ? 1 : b === null ? -1 : collator.compare(a, b)))
      .map(([category, components]) => ({
        category,
        components: components.sort(
          (a, b) => collator.compare(a.name, b.name) || collator.compare(a.tag, b.tag),
        ),
      }));
    groups.push({ library, categories });
  }
  return groups;
}

/** The first `<prefix>-component`, `<prefix>-component-2`... tag no component in `taken` uses. */
export function newComponentTag(prefix: string, taken: ReadonlySet<string>): string {
  const base = `${prefix}-component`;
  if (!taken.has(base)) return base;
  for (let index = 2; ; index += 1) {
    const tag = `${base}-${index}`;
    if (!taken.has(tag)) return tag;
  }
}
