export { isSecret } from "./secret-field";
export const name = "@virta/snapshot";
export { accessibleName, describeTarget, normalizeText, resolveTarget, roleOf } from "./resolve";
export type { Resolution, ResolveVia } from "./resolve";
export * from "./actions";
export {
  fallbacksFor,
  MAX_FALLBACK_NAME_LENGTH,
  MAX_FALLBACK_TEXT_LENGTH,
  targetFor,
  uniqueSelector,
  vidOf,
} from "./fallbacks";
export { createRandom, DEFAULT_EPOCH, installDeterminism, seedFrom } from "./determinism";
export type { Determinism, DeterminismOptions, VirtualClock } from "./determinism";
export { resetPointer } from "./events";
export type { ActionOptions } from "./events";
export {
  forceClass,
  PSEUDO_STATES,
  refreshPseudoRules,
  rewritePseudoRules,
  rewriteSelector,
} from "./pseudo-rewrite";
export type { PseudoState } from "./pseudo-rewrite";
export { prepareSnapshot, runSnapshot } from "./run";
export type { PreparedSnapshot, PrepareOptions, RunOptions, RunResult, Size } from "./run";
export { quickElement } from "./quick-element";
export * from "./recording-limits";
