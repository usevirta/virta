export * from "./edits";
export * from "./page-html";
export { normalizeVids, isValidVid, setVidEdit, vidsInText } from "./normalize";
export type { NormalizeVidsOptions, NormalizeVidsResult } from "./normalize";
export { reconcileVids, RECONCILE_THRESHOLD } from "./reconcile";
export type { ReconcileVidsOptions, ReconcileVidsResult, VidMatch } from "./reconcile";
export { collectVidElements, VID_ATTRIBUTE } from "./parse";
export type { VidAttributeSpan, VidElement } from "./parse";
export { createOrphanRegistry, findOrphanedRefs, orphanRefKey } from "./orphans";
export type {
  OrphanedRef,
  OrphanQuery,
  OrphanRefProvider,
  OrphanRegistry,
  OrphanSources,
} from "./orphans";
