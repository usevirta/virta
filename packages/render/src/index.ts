export const name = "@virta/render";
export { composeFrameDocument, runtimeUrl } from "./compose";
export type {
  ComposeEditorFrameInput,
  ComposeExportFrameInput,
  ComposeFrameInput,
  FrameComponents,
  FrameLibrary,
  SnapshotEngineBundle,
} from "./compose";
export {
  COMPONENT_ENGINE_GLOBAL,
  componentScriptElement,
  componentTagNames,
  usedComponentDefinitions,
} from "./components";
export type { ComponentScriptInput, FrameComponentDefinition } from "./components";
export { buildFrameCsp, normalizeImportOrigin, normalizeRenderOrigin } from "./csp";
export type { ImportOriginGrant } from "./csp";
export { grantedImportOrigins, importElements, sha256Integrity } from "./imports";
export type { FrameImport, ImportOriginRule } from "./imports";
export {
  librarySheetId,
  RESET_CSS,
  SHEET_ATTRIBUTE,
  SHEET_IDS,
  SNAPSHOT_ATTRIBUTE,
  snapshotAttribute,
} from "./parts";
export type { FrameSnapshot } from "./parts";
export { assetRefKey, collectAssetRefs, rewriteAssetRefs } from "./assets";
export type { AssetReference, AssetResolver, AssetSources } from "./assets";
export {
  escapeCss,
  escapeHtml,
  renderTemplate,
  renderTemplateReport,
  templateKeys,
  TEMPLATE_LIMITS,
} from "./template";
export type { TemplateData, TemplateLimit, TemplateRender } from "./template";
export { rewriteHtml } from "./html";
