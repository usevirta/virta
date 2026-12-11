import { z } from "zod";
import { AssetId, Vid } from "./ids";

export const TargetFallback = z.object({
  css: z.string().optional(),
  text: z.string().optional(),
  role: z.string().optional(),
  name: z.string().optional(),
});
export type TargetFallback = z.infer<typeof TargetFallback>;

/** An element of the page html, by its vid. */
export const VidTarget = z.object({
  vid: Vid,
  /** Used only when the vid no longer exists. */
  fallback: TargetFallback.optional(),
});
export type VidTarget = z.infer<typeof VidTarget>;

/**
 * An element without a vid (created by the page's js), recorded with its fallbacks only: it is
 * found by them alone, never proposed as a repair and never tracked as a vid reference. Strict,
 * so a target whose vid is malformed fails instead of losing it.
 */
export const FallbackTarget = z.strictObject({
  fallback: TargetFallback.refine(
    (fallback) =>
      fallback.css !== undefined || fallback.text !== undefined || fallback.role !== undefined,
    "a fallback-only target needs a css, text or role fallback",
  ),
});
export type FallbackTarget = z.infer<typeof FallbackTarget>;

export const Target = z.union([VidTarget, FallbackTarget]);
export type Target = z.infer<typeof Target>;

/** The vid of a target, or null for a fallback-only target. */
export function targetVid(target: Target): Vid | null {
  return "vid" in target ? target.vid : null;
}

export const Modifier = z.enum(["shift", "alt", "ctrl", "meta"]);
export type Modifier = z.infer<typeof Modifier>;

const PseudoState = z.enum(["hover", "focus", "active", "focus-visible"]);

export const KnownAction = z.discriminatedUnion("t", [
  z.object({
    t: z.literal("click"),
    target: Target,
    button: z.enum(["left", "right"]).optional(),
    modifiers: z.array(Modifier).optional(),
    count: z.union([z.literal(1), z.literal(2)]).optional(),
  }),
  z.object({ t: z.literal("hover"), target: Target }),
  z.object({ t: z.literal("focus"), target: Target }),
  z.object({ t: z.literal("blur"), target: Target }),
  z.object({
    t: z.literal("type"),
    target: Target,
    text: z.string(),
    replace: z.boolean().optional(),
  }),
  z.object({
    t: z.literal("press"),
    key: z.string(),
    modifiers: z.array(Modifier).optional(),
    target: Target.optional(),
  }),
  z.object({ t: z.literal("check"), target: Target, checked: z.boolean() }),
  z.object({ t: z.literal("select"), target: Target, values: z.array(z.string()) }),
  z.object({ t: z.literal("setValue"), target: Target, value: z.string() }),
  z.object({ t: z.literal("upload"), target: Target, assetIds: z.array(AssetId) }),
  z.object({
    t: z.literal("scroll"),
    target: Target.optional(),
    x: z.number().optional(),
    y: z.number().optional(),
    to: z.enum(["top", "bottom", "element"]).optional(),
  }),
  z.object({
    t: z.literal("drag"),
    from: Target,
    to: z.union([Target, z.object({ dx: z.number(), dy: z.number() })]),
  }),
  z.object({ t: z.literal("submit"), target: Target }),
  z.object({
    t: z.literal("navigate"),
    hash: z.string().optional(),
    query: z.string().optional(),
  }),
  z.object({
    t: z.literal("wait"),
    ms: z.number().nonnegative().optional(),
    for: z.object({ target: Target, state: z.enum(["visible", "hidden", "exists"]) }).optional(),
  }),
  z.object({
    t: z.literal("setAttr"),
    target: Target,
    name: z.string(),
    value: z.string().nullable(),
  }),
  z.object({
    t: z.literal("setClass"),
    target: Target,
    add: z.array(z.string()).optional(),
    remove: z.array(z.string()).optional(),
  }),
  z.object({
    t: z.literal("setStorage"),
    area: z.enum(["local", "session"]),
    key: z.string(),
    value: z.string().nullable(),
  }),
  z.object({ t: z.literal("eval"), code: z.string() }),
  z.object({ t: z.literal("forceState"), target: Target, states: z.array(PseudoState) }),
]);
export type KnownAction = z.infer<typeof KnownAction>;

const knownTypes: ReadonlySet<string> = new Set(KnownAction.options.map((o) => o.shape.t.value));

/**
 * Action with a `t` this version does not know (open vocabulary, 05). Kept
 * as-is so snapshots written by newer versions still validate; the runtime
 * skips and reports them.
 */
export const UnknownAction = z.looseObject({
  t: z.string().refine((t) => !knownTypes.has(t), "known action type with an invalid shape"),
});
export type UnknownAction = z.infer<typeof UnknownAction>;

export const Action = z.union([KnownAction, UnknownAction]);
export type Action = z.infer<typeof Action>;

export function isKnownAction(action: Action): action is KnownAction {
  return knownTypes.has(action.t);
}
