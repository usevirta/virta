/**
 * Problems found while compiling or expanding components. They are reported, never thrown: a
 * broken component must not break the page or the app that renders it.
 */
export type DiagnosticCode =
  /** The definition failed validation and the component was not registered. */
  | "invalid_definition"
  /** Two definitions share a tag; the first one wins. */
  | "duplicate_tag"
  /** The tag is already registered in the custom element registry. */
  | "already_defined"
  /** The template exceeds `LIMITS.maxTemplateNodes` or `LIMITS.maxTemplateDepth`. */
  | "template_too_large"
  /** A `<script>` element was removed from a template: behavior belongs in the component `js`. */
  | "removed_script"
  /** An element was removed from a template (`<meta http-equiv>`, `<base>`, URL animations). */
  | "removed_element"
  /** An attribute was removed from a template (event handler, `srcdoc`, reserved or invalid). */
  | "removed_attribute"
  /** A URL attribute was dropped because its scheme is not allowed. */
  | "unsafe_url"
  /** A `style` attribute built from props was dropped: it could escape or load resources. */
  | "unsafe_style_value"
  /** A placeholder names neither a prop nor a variant axis; it renders empty. */
  | "unknown_prop"
  /** A prop value (attribute or resolved default) is longer than `LIMITS.maxPropValueLength`. */
  | "prop_too_long"
  /** A component template (transitively) contains an instance of itself; not expanded. */
  | "cycle"
  /** Components nested through templates deeper than `LIMITS.maxDepth`; not expanded. */
  | "max_depth"
  /** Expanding would exceed the node, byte or output budget; not expanded. */
  | "budget_exceeded"
  /** The shadow root could not be attached. */
  | "shadow_unavailable"
  /** The component setup hook threw. */
  | "setup_error";

export interface Diagnostic {
  code: DiagnosticCode;
  /** Component tag, when the problem belongs to one. */
  tag?: string;
  message: string;
}

export type DiagnosticReporter = (diagnostic: Diagnostic) => void;

/** Hard limits that keep expansion bounded in editors, workers and exports. */
export const LIMITS = {
  /** Characters of template source. */
  maxTemplateLength: 256 * 1024,
  /** Characters of component CSS. */
  maxCssLength: 1024 * 1024,
  /** Nodes (elements and texts) in one compiled template, slot fallbacks included. */
  maxTemplateNodes: 10_000,
  /** Element nesting inside one template. */
  maxTemplateDepth: 256,
  /** Components nested through templates (a template using a component using a component...). */
  maxDepth: 16,
  /** Nodes created by the expansion of one root instance and everything it nests. */
  maxExpandedNodes: 100_000,
  /** Characters of text and attribute values (and shadow CSS) emitted for one root instance. */
  maxExpandedBytes: 8 * 1024 * 1024,
  /** Characters emitted by one `expandHtml` call, over all its instances. */
  maxOutputLength: 32 * 1024 * 1024,
  /** Characters of a single prop attribute value. */
  maxPropValueLength: 16 * 1024,
} as const;
