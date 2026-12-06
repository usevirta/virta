import { isValidVid } from "@virta/schema/vid";
import { parse } from "postcss";
import type { AtRule, ChildNode, Container, Declaration, Root, Rule } from "postcss";

/*
 * `managedCss` is the sheet written by the visual editor (spec 04): one `.virta-<vid>` rule per
 * styled element, plus `@media` overrides for breakpoints other than the project default.
 *
 * Media query strategy (desktop-first): the default breakpoint is the base, so its declarations
 * go in top-level rules. A narrower breakpoint writes into `@media (max-width: <width>px)`, a
 * wider one into `@media (min-width: <width>px)`. Narrower blocks are ordered from the widest to
 * the narrowest so that, where several `max-width` queries match, the narrowest one wins the
 * cascade; wider blocks are ordered from the narrowest to the widest for the same reason.
 * Base rules always precede the media blocks.
 */

export type ManagedCssErrorCode =
  /** The sheet does not parse; it must be fixed by hand first. */
  | "invalid-css"
  | "invalid-vid"
  | "invalid-property"
  | "invalid-value"
  | "unknown-breakpoint"
  /** A breakpoint width outside 1..100000 px. */
  | "invalid-argument"
  /** A non-default breakpoint has the default's width: no media query can tell them apart. */
  | "breakpoint-conflict"
  | "unknown-vid"
  | "duplicate-vid"
  /** The source cannot be edited safely (e.g. a start tag that does not re-tokenize exactly). */
  | "unsafe-edit";

export class ManagedCssError extends Error {
  constructor(
    readonly code: ManagedCssErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "ManagedCssError";
  }
}

/** The project breakpoints the sheet is written for (02 · ProjectSettings). */
export interface ManagedBreakpoints {
  breakpoints: readonly { id: string; width: number }[];
  defaultBreakpointId: string;
}

export interface MediaCondition {
  feature: "min-width" | "max-width";
  width: number;
}

export const MANAGED_CLASS_PREFIX = "virta-";

/** Breakpoint widths written into media queries, in px: plain numbers that read back exactly. */
const MIN_WIDTH = 1;
const MAX_WIDTH = 100000;

/** The class carried by an element styled by the visual editor. */
export function managedClassName(vid: string): string {
  if (!isValidVid(vid)) throw new ManagedCssError("invalid-vid", `Invalid vid: ${vid}`);
  return `${MANAGED_CLASS_PREFIX}${vid}`;
}

/** The `@media` condition for a breakpoint, or `null` for the default breakpoint (base rules). */
export function breakpointMedia(
  breakpointId: string,
  settings: ManagedBreakpoints,
): MediaCondition | null {
  const breakpoint = settings.breakpoints.find((b) => b.id === breakpointId);
  if (!breakpoint) {
    throw new ManagedCssError("unknown-breakpoint", `Unknown breakpoint: ${breakpointId}`);
  }
  if (breakpointId === settings.defaultBreakpointId) return null;
  const base = settings.breakpoints.find((b) => b.id === settings.defaultBreakpointId);
  if (!base) {
    throw new ManagedCssError(
      "unknown-breakpoint",
      `Unknown default breakpoint: ${settings.defaultBreakpointId}`,
    );
  }
  const { width } = breakpoint;
  for (const value of [width, base.width]) {
    if (!(value >= MIN_WIDTH && value <= MAX_WIDTH)) {
      throw new ManagedCssError("invalid-argument", `Invalid breakpoint width: ${value}`);
    }
  }
  if (width === base.width) {
    throw new ManagedCssError(
      "breakpoint-conflict",
      `Breakpoint ${breakpointId} has the default breakpoint's width`,
    );
  }
  return { feature: width < base.width ? "max-width" : "min-width", width };
}

/** `@media` params as written for a new block. */
export function mediaParams(condition: MediaCondition): string {
  return `(${condition.feature}: ${condition.width}px)`;
}

const MEDIA_PARAMS = /^\((min-width|max-width):(\d+(?:\.\d+)?)px\)$/;

/** Reads a single `(min-width|max-width: <n>px)` condition, ignoring case and whitespace. */
export function parseMediaParams(params: string): MediaCondition | null {
  const match = MEDIA_PARAMS.exec(params.toLowerCase().replace(/\s+/g, ""));
  if (!match) return null;
  return { feature: match[1] as MediaCondition["feature"], width: Number(match[2]) };
}

/** A top-level `@media` block written in the managed form, with its condition. */
export function managedMedia(node: ChildNode): MediaCondition | null {
  if (node.type !== "atrule" || node.name.toLowerCase() !== "media") return null;
  return parseMediaParams(node.params);
}

export function parseManagedCss(css: string): Root {
  try {
    return parse(css);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ManagedCssError("invalid-css", `managedCss does not parse: ${reason}`);
  }
}

/**
 * The container holding the declarations for a condition: the root for the default breakpoint,
 * otherwise the last top-level `@media` block with exactly that condition.
 */
export function findContainer(root: Root, condition: MediaCondition | null): Root | AtRule | null {
  if (!condition) return root;
  let found: AtRule | null = null;
  for (const node of root.nodes) {
    const media = managedMedia(node);
    if (media && media.feature === condition.feature && media.width === condition.width) {
      found = node as AtRule;
    }
  }
  return found;
}

/** Rules whose selector is exactly `.virta-<vid>`, in source order. */
export function vidRules(container: Container, vid: string): Rule[] {
  const selector = `.${managedClassName(vid)}`;
  return (container.nodes ?? []).filter(
    (node): node is Rule => node.type === "rule" && node.selector.trim() === selector,
  );
}

/** Custom properties are case-sensitive; every other property name is not. */
export function propertyKey(prop: string): string {
  return prop.startsWith("--") ? prop : prop.toLowerCase();
}

export function declarationValue(decl: Declaration): string {
  return decl.important ? `${decl.value} !important` : decl.value;
}

/** Merges the declarations of rules in source order: a later declaration wins. */
export function mergeDeclarations(rules: readonly Rule[]): Map<string, string> {
  const merged = new Map<string, string>();
  for (const rule of rules) {
    for (const node of rule.nodes) {
      if (node.type === "decl") merged.set(propertyKey(node.prop), declarationValue(node));
    }
  }
  return merged;
}

/**
 * The declarations written for an element at a breakpoint: the `.virta-<vid>` rules of that
 * breakpoint's container, merged in source order. Values keep a trailing ` !important`. Rules
 * with any other selector (including compound ones such as `.virta-<vid>:hover`) are not read.
 */
export function readDeclarations(
  css: string,
  vid: string,
  breakpoint: string,
  breakpoints: ManagedBreakpoints,
): Record<string, string> {
  const condition = breakpointMedia(breakpoint, breakpoints);
  const container = findContainer(parseManagedCss(css), condition);
  if (!container) return {};
  return Object.fromEntries(mergeDeclarations(vidRules(container, vid)));
}
