/**
 * Computed properties the frame runtime reports for the element selected in edit mode
 * (`getElementInfo`), read by the Design tab panels through `useSelectedElement().computed`.
 * A panel that needs another property adds it here; the runtime accepts at most
 * `MAX_INSPECTED_PROPERTIES` names.
 */
export const INSPECTED_PROPERTIES = [
  // Layout
  "display",
  "flex-direction",
  "flex-wrap",
  "justify-content",
  "align-items",
  "align-content",
  "row-gap",
  "column-gap",
  "grid-template-columns",
  "grid-template-rows",
  "grid-auto-flow",
  "position",
  // Size
  "box-sizing",
  "width",
  "height",
  "min-width",
  "max-width",
  "min-height",
  "max-height",
  "flex-grow",
  "flex-shrink",
  "flex-basis",
  "align-self",
  // Spacing
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  // Appearance
  "background-color",
  "background-image",
  "border-top-width",
  "border-right-width",
  "border-bottom-width",
  "border-left-width",
  "border-top-style",
  "border-right-style",
  "border-bottom-style",
  "border-left-style",
  "border-top-color",
  "border-right-color",
  "border-bottom-color",
  "border-left-color",
  "border-top-left-radius",
  "border-top-right-radius",
  "border-bottom-right-radius",
  "border-bottom-left-radius",
  "opacity",
  "box-shadow",
  // Typography
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "line-height",
  "letter-spacing",
  "text-align",
  "text-transform",
  "text-decoration-line",
  "color",
] as const;

export type InspectedProperty = (typeof INSPECTED_PROPERTIES)[number];
