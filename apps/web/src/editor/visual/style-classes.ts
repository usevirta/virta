import { slugify } from "@virta/tokens";

/*
 * Text and effect styles on an element (08 · CSS generation): the project's `.ts-<name>` and
 * `.fx-<name>` classes (`generateStylesCss`), added to or removed from its `class` attribute.
 */

export type StylePrefix = "ts-" | "fx-";

export type StyleClass<T> = { style: T; className: string };

/** The classes of a project's styles, named as `generateStylesCss` names them, sorted by name. */
export function styleClasses<T extends { id: string; name: string }>(
  styles: Readonly<Record<string, T>>,
  prefix: StylePrefix,
): StyleClass<T>[] {
  return Object.values(styles)
    .map((style) => ({ style, slug: slugify(style.name) || style.id }))
    .sort((a, b) => a.slug.localeCompare(b.slug) || a.style.id.localeCompare(b.style.id))
    .map(({ style, slug }) => ({ style, className: `${prefix}${slug}` }));
}

const classesOf = (attribute: string) => attribute.split(/\s+/).filter((name) => name !== "");

/**
 * The element's style class of a kind (`ts-*`, `fx-*`), a project style's or one left by a style
 * deleted or renamed since; empty when none.
 */
export function currentStyleClass(attribute: string, prefix: StylePrefix): string {
  return classesOf(attribute).find((name) => name.startsWith(prefix)) ?? "";
}

/**
 * The class attribute with `next` as its only style class of the kind (`""`: none): every
 * `ts-*` (or `fx-*`) class goes, stale ones included; the other classes keep their order and a
 * new class goes last.
 */
export function withStyleClass(attribute: string, prefix: StylePrefix, next: string): string {
  const kept = classesOf(attribute).filter((name) => !name.startsWith(prefix));
  return [...kept, ...(next === "" ? [] : [next])].join(" ");
}
