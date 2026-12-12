import type { Variable } from "./doc";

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
