import { LIMITS } from "./diagnostics";
import type { DiagnosticReporter } from "./diagnostics";
import type { PropDef, VariantAxis } from "@virta/schema";

/**
 * Props and variants are attributes of the instance host. Values are parsed per `PropDef.type`
 * and can be used in the template with `{{name}}` placeholders (text and attribute values only).
 * A placeholder is plain substitution: no expressions, no sections, no raw HTML. Values become
 * text nodes or attribute values, so they can never add markup or attributes.
 */
export type PropValue = string | number | boolean | null;

/** Prop and variant names: lowercase attribute names, so HTML parsing never changes them. */
export const PROP_NAME = /^[a-z_][a-z0-9_.-]*$/;

/** `{{ name }}`; the name follows `PROP_NAME`. */
const PLACEHOLDER = /\{\{\s*([a-z_][a-z0-9_.-]*)\s*\}\}/g;

/** A piece of interpolated text: literal text or the value of a prop/variant. */
export type TextPart = string | { name: string };

/**
 * Splits text into literal and placeholder parts. `known` holds the prop and variant names;
 * an unknown name is reported and renders empty.
 */
export function parsePlaceholders(
  text: string,
  known: ReadonlySet<string>,
  report: DiagnosticReporter,
  tag: string,
): TextPart[] {
  const parts: TextPart[] = [];
  let last = 0;
  for (const match of text.matchAll(PLACEHOLDER)) {
    const name = match[1]!;
    if (match.index > last) parts.push(text.slice(last, match.index));
    if (known.has(name)) {
      parts.push({ name });
    } else {
      report({ code: "unknown_prop", tag, message: `Unknown placeholder {{${name}}}` });
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

export function hasPlaceholder(parts: readonly TextPart[]): boolean {
  return parts.some((part) => typeof part !== "string");
}

/** A token prop holds a CSS custom property name, used as `var({{name}})`. */
const TOKEN_NAME = /^--[A-Za-z0-9_-]+$/;

function stringDefault(def: PropDef): string | null {
  return typeof def.default === "string" ? def.default : null;
}

/** Parses one prop attribute value (`null` when absent) according to its type. */
export function parsePropValue(def: PropDef, raw: string | null): PropValue {
  switch (def.type) {
    case "boolean":
      // HTML boolean attribute: presence means true; `="false"` is accepted as false.
      if (raw === null) return typeof def.default === "boolean" ? def.default : false;
      return raw.trim().toLowerCase() !== "false";
    case "number": {
      const parsed = raw === null || raw.trim() === "" ? Number.NaN : Number(raw);
      if (Number.isFinite(parsed)) return parsed;
      return typeof def.default === "number" && Number.isFinite(def.default) ? def.default : null;
    }
    case "enum": {
      const options = def.options ?? [];
      if (raw !== null && options.includes(raw)) return raw;
      const fallback = stringDefault(def);
      if (fallback !== null && options.includes(fallback)) return fallback;
      return options[0] ?? null;
    }
    case "token": {
      if (raw !== null && TOKEN_NAME.test(raw)) return raw;
      const fallback = stringDefault(def);
      return fallback !== null && TOKEN_NAME.test(fallback) ? fallback : null;
    }
    case "string":
    case "asset":
      return raw ?? stringDefault(def);
  }
}

/** Variant value: the attribute when it names a value of the axis, otherwise the first value. */
export function parseVariantValue(axis: VariantAxis, raw: string | null): string {
  return raw !== null && axis.values.includes(raw) ? raw : axis.values[0]!;
}

export interface PropSchema {
  props: readonly PropDef[];
  variants: readonly VariantAxis[];
}

/**
 * Reads every prop and variant of an instance through `getAttribute`. An attribute longer than
 * `LIMITS.maxPropValueLength` is ignored (the default applies); a resolved value over the limit
 * (a long default, option or variant value) becomes `null`. Both are reported.
 */
export function readPropValues(
  schema: PropSchema,
  getAttribute: (name: string) => string | null,
  report: DiagnosticReporter,
  tag: string,
): Map<string, PropValue> {
  const values = new Map<string, PropValue>();
  const read = (name: string): string | null => {
    const raw = getAttribute(name);
    if (raw !== null && raw.length > LIMITS.maxPropValueLength) {
      report({ code: "prop_too_long", tag, message: `Value of "${name}" is too long` });
      return null;
    }
    return raw;
  };
  const capped = (name: string, value: PropValue): PropValue => {
    if (typeof value !== "string" || value.length <= LIMITS.maxPropValueLength) return value;
    report({ code: "prop_too_long", tag, message: `Resolved value of "${name}" is too long` });
    return null;
  };
  for (const def of schema.props) {
    values.set(def.name, capped(def.name, parsePropValue(def, read(def.name))));
  }
  for (const axis of schema.variants) {
    values.set(axis.name, capped(axis.name, parseVariantValue(axis, read(axis.name))));
  }
  return values;
}

/** Text form of a value: `null` is empty, numbers use the ECMAScript conversion. */
export function formatPropValue(value: PropValue | undefined): string {
  if (value === null || value === undefined) return "";
  return String(value);
}
