export const name = "@virta/components";
export { defineComponents, getInstanceHost } from "./define";
export type { DefineComponentsOptions, DefineComponentsResult, SetupHook } from "./define";
export { compileComponents, ComponentDefinition } from "./definition";
export type {
  CompiledComponent,
  CompileComponentsResult,
  ComponentDefinitionInput,
  ComponentRegistry,
} from "./definition";
export { LIMITS } from "./diagnostics";
export type { Diagnostic, DiagnosticCode, DiagnosticReporter } from "./diagnostics";
export { deriveVid, expandHtml, PART_ATTRIBUTE } from "./expand";
export type { ExpandHtmlOptions, ExpandHtmlResult, RenderOptions } from "./expand";
export { formatPropValue, parsePropValue, parseVariantValue } from "./props";
export type { PropValue } from "./props";
export { assignSlots, DEFAULT_SLOT } from "./slots";
export { COMPONENT_STYLE_ATTRIBUTE, lightComponentCss } from "./styles";
