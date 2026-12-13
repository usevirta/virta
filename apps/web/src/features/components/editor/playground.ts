import {
  COMPONENT_ATTRIBUTE_PATTERN,
  type Component,
  type PropDef,
  type VariantAxis,
} from "@virta/schema";

/*
 * The live preview of the component editor (07 · Component): one instance per combination of
 * variant values, with the prop values set in the playground, composed as a small page that the
 * frame renders with the real component engine.
 */

/** The preview never shows more cells than this (the first combinations, in axis order). */
export const MAX_PREVIEW_CELLS = 24;

/**
 * What the playground sets: per variant axis a value, or null to show every value; per prop a
 * value (a boolean prop is `true` or `false`).
 */
export type Playground = {
  axes: Readonly<Record<string, string | null>>;
  props: Readonly<Record<string, string | boolean>>;
};

export const EMPTY_PLAYGROUND: Playground = { axes: {}, props: {} };

/** Attributes of an instance host, in order: name and value ("" for a bare boolean attribute). */
export type HostAttributes = readonly (readonly [string, string])[];

export type PreviewCell = { attributes: HostAttributes; caption: string };

export const escapeText = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const escapeAttribute = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

/**
 * ` name="value"` for each attribute, ` name` for a bare one; values escaped, names that are not
 * attribute names under the component rules left out (read data is never trusted as markup).
 */
export function attributeString(attributes: HostAttributes): string {
  return attributes
    .filter(([name]) => COMPONENT_ATTRIBUTE_PATTERN.test(name))
    .map(([name, value]) => (value === "" ? ` ${name}` : ` ${name}="${escapeAttribute(value)}"`))
    .join("");
}

/** The value a prop starts with in the playground: its default, the first option of an enum. */
export function defaultPropValue(prop: PropDef): string | boolean {
  if (prop.type === "boolean") return prop.default === true || prop.default === "true";
  const value = prop.default;
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (prop.type === "enum") return prop.options?.[0] ?? "";
  return "";
}

/**
 * The attribute a prop value becomes on the host, null for none: a boolean is present or absent,
 * an empty value is left out so the component falls back to its default.
 */
export function propAttribute(prop: PropDef, value: string | boolean): string | null {
  if (prop.type === "boolean") return value === true ? "" : null;
  const text = String(value);
  return text === "" ? null : text;
}

/**
 * The combinations of variant values shown: every value of the axes the playground leaves open,
 * the chosen value of the others, at most `MAX_PREVIEW_CELLS`. Axes without a name or values are
 * skipped.
 */
export function variantCombos(
  variants: readonly VariantAxis[],
  chosen: Playground["axes"],
): Record<string, string>[] {
  let combos: Record<string, string>[] = [{}];
  for (const axis of variants) {
    if (axis.name === "" || axis.values.length === 0) continue;
    const pick = chosen[axis.name];
    const values = pick != null && axis.values.includes(pick) ? [pick] : axis.values;
    const next: Record<string, string>[] = [];
    for (const base of combos) {
      for (const value of values) {
        next.push({ ...base, [axis.name]: value });
        if (next.length >= MAX_PREVIEW_CELLS) break;
      }
      if (next.length >= MAX_PREVIEW_CELLS) break;
    }
    combos = next;
  }
  return combos;
}

/** The preview cells: one per variant combination, every host carrying the playground props. */
export function previewCells(
  component: Pick<Component, "props" | "variants">,
  playground: Playground,
  defaultCaption: string,
): PreviewCell[] {
  const props: [string, string][] = [];
  for (const prop of component.props) {
    const value = playground.props[prop.name] ?? defaultPropValue(prop);
    const attribute = propAttribute(prop, value);
    if (attribute !== null) props.push([prop.name, attribute]);
  }
  return variantCombos(component.variants ?? [], playground.axes).map((combo) => {
    const variant = Object.entries(combo);
    return {
      attributes: [...variant, ...props],
      caption:
        variant.length === 0
          ? defaultCaption
          : variant.map(([name, value]) => `${name}=${value}`).join(" "),
    };
  });
}

/** Page markup of the preview: the cells in a wrapping grid, each instance over its caption. */
export function previewHtml(tag: string, cells: readonly PreviewCell[]): string {
  const items = cells.map(
    (cell) =>
      `<div class="pv-cell"><${tag}${attributeString(cell.attributes)}></${tag}>` +
      `<span class="pv-cap">${escapeText(cell.caption)}</span></div>`,
  );
  return `<div class="pv-grid">${items.join("")}</div>`;
}

/**
 * Page css of the preview (frame content, not interface: it follows the page, not UI tokens). The
 * page takes the interface's color scheme: with the same scheme as the app the iframe is
 * transparent (the themed background behind it shows) and default text follows the scheme.
 */
export const previewCss = (scheme: "light" | "dark") =>
  `:root{color-scheme:${scheme}}${PREVIEW_CSS}`;

const PREVIEW_CSS = [
  ".pv-grid{display:flex;flex-wrap:wrap;gap:22px 28px;align-items:flex-start;padding:18px}",
  ".pv-cell{display:flex;flex-direction:column;gap:10px;align-items:flex-start}",
  ".pv-cap{font:500 11px/1 ui-monospace,Menlo,monospace;opacity:.6}",
  ".pv-thumb{display:grid;place-items:center;height:100vh;padding:12px;overflow:hidden}",
].join("");

/** The page behind the previews (frame content, not interface): it does not follow the theme. */
export const PREVIEW_SURFACES = {
  light: { scheme: "light", background: "#fbf8f2" },
  sand: { scheme: "light", background: "#e9e1d0" },
  dark: { scheme: "dark", background: "#171916" },
} as const;
export type PreviewSurface = keyof typeof PREVIEW_SURFACES;

/** Page css of a preview on `surface`. */
export const surfaceCss = (surface: PreviewSurface) =>
  `${previewCss(PREVIEW_SURFACES[surface].scheme)}:root{background:${PREVIEW_SURFACES[surface].background}}`;
