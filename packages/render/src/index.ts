export const name = "@virta/render";
export { composeFrameDocument, runtimeUrl } from "./compose";
export type {
  ComposeEditorFrameInput,
  ComposeExportFrameInput,
  ComposeFrameInput,
  FrameComponents,
  FrameLibrary,
} from "./compose";
export { buildFrameCsp, normalizeImportOrigin, normalizeRenderOrigin } from "./csp";
export { librarySheetId, RESET_CSS, SHEET_ATTRIBUTE, SHEET_IDS } from "./parts";
export type { AssetReference, AssetResolver } from "./assets";
