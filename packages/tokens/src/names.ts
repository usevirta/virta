import type { Variable } from "@virta/schema";

type NamedVariable = Pick<Variable, "name" | "cssName"> & { id: string };

/**
 * Turns a name into a CSS-safe slug: lowercase, `/` and whitespace become `-`,
 * any other character outside `[a-z0-9_-]` is dropped to `-`, runs of `-` collapse.
 * Variables, styles, collections and modes all go through it so names stay consistent.
 */
export function slugify(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[\s/]+/g, "-")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
}

const CSS_NAME_OVERRIDE = /^--[a-zA-Z0-9_-]+$/;

/** Normalizes a user supplied custom property name to its `--name` form; undefined when it is not a valid name. */
export function normalizeCssNameOverride(value: string): string | undefined {
  const trimmed = value.trim();
  const candidate = trimmed.startsWith("--") ? trimmed : `--${trimmed}`;
  return CSS_NAME_OVERRIDE.test(candidate) ? candidate : undefined;
}

/**
 * Custom property name of a variable: its `cssName` override, otherwise `--` plus the
 * slugified name (`color/brand/primary` becomes `--color-brand-primary`).
 */
export function cssName(variable: NamedVariable): string {
  if (variable.cssName !== undefined) {
    const override = normalizeCssNameOverride(variable.cssName);
    if (override) return override;
  }
  return `--${slugify(variable.name) || variable.id}`;
}

/** Slug used in `data-mode-<slug>` attributes and selectors. */
export function collectionSlug(collection: { id: string; name: string }): string {
  return slugify(collection.name) || collection.id;
}

/** Slug of a mode name, used as the attribute value in `data-mode-<collection>="<mode>"`. */
export function modeSlug(mode: { id: string; name: string }): string {
  return slugify(mode.name) || mode.id;
}

/** Attribute name that selects the mode of a collection on `<html>` or any element. */
export function modeAttribute(collection: { id: string; name: string }): string {
  return `${MODE_ATTRIBUTE_PREFIX}${collectionSlug(collection)}`;
}

/**
 * Name of the `<html>` attribute exposing a string or boolean variable: `data-` plus its custom
 * property name without `--`, lowercased (HTML attribute names are case-insensitive, so a
 * `--Flag-Beta` override is `data-flag-beta`).
 */
export function dataAttributeName(variable: NamedVariable): string {
  return `data-${cssName(variable).slice(2)}`.toLowerCase();
}

/**
 * Attribute value of every mode of a collection. Modes are unique by slug; when concurrent edits
 * produce two modes with the same slug, the first one (in list order) keeps it and the later ones
 * are selected by their id, listed in `duplicates`.
 */
export function modeSlugs<Id extends string>(collection: {
  modes: readonly { id: Id; name: string }[];
}): { slugs: Map<Id, string>; duplicates: Id[] } {
  const slugs = new Map<Id, string>();
  const used = new Set<string>();
  const duplicates: Id[] = [];
  for (const mode of collection.modes) {
    let slug = modeSlug(mode);
    if (used.has(slug)) {
      duplicates.push(mode.id);
      slug = mode.id;
    }
    used.add(slug);
    slugs.set(mode.id, slug);
  }
  return { slugs, duplicates };
}

/** Prefix of the attributes reserved for mode selection; no variable attribute may use it. */
export const MODE_ATTRIBUTE_PREFIX = "data-mode-";
