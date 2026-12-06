import { z } from "zod";
import { CollectionId, ModeId, StyleId, VarId } from "./ids";

/** A literal that can be bound to a variable instead: `T | { var: VarId }`. */
export function Bindable<T extends z.ZodType>(schema: T) {
  return z.union([schema, z.object({ var: VarId })]);
}
export type Bindable<T> = T | { var: VarId };

export const VariableType = z.enum(["color", "number", "string", "boolean"]);
export type VariableType = z.infer<typeof VariableType>;

export const VariableScope = z.enum([
  "fill",
  "stroke",
  "text",
  "radius",
  "gap",
  "spacing",
  "size",
  "font-family",
  "font-weight",
  "opacity",
  "effect",
]);
export type VariableScope = z.infer<typeof VariableScope>;

export const VariableValue = z.union([z.string(), z.number(), z.boolean()]);
export type VariableValue = z.infer<typeof VariableValue>;

export const VariableAlias = z.object({ alias: VarId });
export type VariableAlias = z.infer<typeof VariableAlias>;

const valueMatchesType: Record<VariableType, (v: VariableValue) => boolean> = {
  color: (v) => typeof v === "string",
  string: (v) => typeof v === "string",
  number: (v) => typeof v === "number",
  boolean: (v) => typeof v === "boolean",
};

export const Variable = z
  .object({
    id: VarId,
    /** Hierarchical, '/'-separated, e.g. `color/brand/primary`. */
    name: z.string().min(1),
    type: VariableType,
    values: z.record(ModeId, z.union([VariableValue, VariableAlias])),
    scopes: z.array(VariableScope).optional(),
    cssName: z.string().optional(),
    description: z.string().optional(),
    hiddenFromPublishing: z.boolean().optional(),
  })
  .superRefine((variable, ctx) => {
    for (const [modeId, value] of Object.entries(variable.values)) {
      if (typeof value === "object") continue;
      if (!valueMatchesType[variable.type](value)) {
        ctx.addIssue({
          code: "custom",
          path: ["values", modeId],
          message: `value does not match variable type "${variable.type}"`,
        });
      }
    }
  });
export type Variable = z.infer<typeof Variable>;

export const Mode = z.object({ id: ModeId, name: z.string() });
export type Mode = z.infer<typeof Mode>;

export const Collection = z
  .object({
    id: CollectionId,
    name: z.string(),
    modes: z.array(Mode).min(1),
    defaultModeId: ModeId,
    variables: z.record(VarId, Variable),
  })
  .superRefine((collection, ctx) => {
    if (!collection.modes.some((mode) => mode.id === collection.defaultModeId)) {
      ctx.addIssue({
        code: "custom",
        path: ["defaultModeId"],
        message: "defaultModeId must reference one of the collection modes",
      });
    }
  });
export type Collection = z.infer<typeof Collection>;

export const TextStyle = z.object({
  id: StyleId,
  name: z.string(),
  fontFamily: Bindable(z.string()),
  fontWeight: Bindable(z.number()),
  fontSize: Bindable(z.number()),
  lineHeight: Bindable(z.union([z.number(), z.string()])),
  letterSpacing: Bindable(z.number()),
  textTransform: z.enum(["none", "uppercase", "lowercase", "capitalize"]).optional(),
});
export type TextStyle = z.infer<typeof TextStyle>;

export const Effect = z.union([
  z.object({
    type: z.enum(["drop-shadow", "inner-shadow"]),
    x: z.number(),
    y: z.number(),
    blur: z.number(),
    spread: z.number(),
    color: Bindable(z.string()),
  }),
  z.object({
    type: z.enum(["layer-blur", "background-blur"]),
    radius: z.number(),
  }),
]);
export type Effect = z.infer<typeof Effect>;

/** Most effects one effect style can hold; readers drop (and report) the extra ones. */
export const MAX_EFFECTS_PER_STYLE = 64;

/**
 * Position of a stored effect: its numeric `order` field (fractional, so moving an effect
 * rewrites only that field), or its index in the stored list when it has none.
 */
export function effectOrder(entry: unknown, index: number): number {
  if (typeof entry === "object" && entry !== null && "order" in entry) {
    const order: unknown = entry.order;
    if (typeof order === "number" && Number.isFinite(order)) return order;
  }
  return index;
}

/** Stored effects in display order: by `order`, then by stored position. */
export function sortEffects<T>(entries: readonly T[]): T[] {
  return entries
    .map((entry, index) => ({ entry, index, order: effectOrder(entry, index) }))
    .sort((a, b) => a.order - b.order || a.index - b.index)
    .map(({ entry }) => entry);
}

export const EffectStyle = z.object({
  id: StyleId,
  name: z.string(),
  /** Stored entries also carry `order` (see `effectOrder`); reading sorts by it and drops it. */
  effects: z.preprocess(
    (value) => (Array.isArray(value) ? sortEffects(value) : value),
    z.array(Effect).max(MAX_EFFECTS_PER_STYLE),
  ),
});
export type EffectStyle = z.infer<typeof EffectStyle>;

export const GridStyle = z.object({
  id: StyleId,
  name: z.string(),
  columns: z.number().int().positive(),
  gutter: Bindable(z.number()),
  margin: Bindable(z.number()),
  maxWidth: z.number().positive().optional(),
});
export type GridStyle = z.infer<typeof GridStyle>;

export const TokenSet = z.object({
  collections: z.record(CollectionId, Collection),
  textStyles: z.record(StyleId, TextStyle),
  effectStyles: z.record(StyleId, EffectStyle),
  gridStyles: z.record(StyleId, GridStyle),
});
export type TokenSet = z.infer<typeof TokenSet>;
