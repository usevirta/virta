import type { VisualElement } from "../../../editor/visual/useSelectedElement";
import type { ComponentType } from "react";

/**
 * The property panels of the Design tab for an element selected in frame edit mode (04 · Visual
 * editor: Content, Layout, Size, Spacing, Appearance, Typography, Structure, ...).
 *
 * A panel is a component registered with `defineDesignSection` from its own module, which the
 * Design tab imports. It renders one `Section` of the design system and gets the selection:
 *
 * - `element.computed` — the rendered element (`computed.styles` holds `INSPECTED_PROPERTIES`,
 *   plus attributes, text, `textOnly`, rect and `parent.display` / `parent.flexDirection`);
 * - `element.declarations` — what `managedCss` sets for it at the active breakpoint;
 * - `element.written` — the element as `html` writes it (attributes, text if text only);
 * - `element.breakpoint` — where style edits go;
 * - `element.editable` — controls are disabled when false (view only, element not in the source);
 * - `element.apply(edit)` — writes a `VisualEdit` (`style`, `text`, `attribute`) in one undo step
 *   and returns the outcome, which the panel reports (e.g. a toast for `rejected`). The lock is
 *   checked at that moment.
 *
 * Rules for panels:
 *
 * - Never write the page source directly, only through `apply`.
 * - `computed` is produced by the page's own code and is untrusted: display it, never write it
 *   back. An edit carries only what the user entered or picked.
 * - Offer text editing only for a text-only element: `written.text` is not null and
 *   `computed.textOnly` is not false (no child elements). `apply` also rejects a `text` edit on
 *   an element with child elements in the source (`invalid-target`), so children are never
 *   replaced.
 */

export type DesignSectionProps = { element: VisualElement };

export type DesignSectionDefinition = {
  /** Stable id. */
  id: string;
  /** Position in the tab, ascending: Content 10, Component 20, Layout 30, Size 40, ... */
  order: number;
  component: ComponentType<DesignSectionProps>;
};

const sections = new Map<string, DesignSectionDefinition>();
let ordered: readonly DesignSectionDefinition[] = [];

/** Registers a panel; registering an id again replaces it. */
export function defineDesignSection(definition: DesignSectionDefinition): void {
  sections.set(definition.id, definition);
  ordered = [...sections.values()].sort((a, b) => a.order - b.order);
}

/** Removes a panel (tests). */
export function removeDesignSection(id: string): void {
  if (!sections.delete(id)) return;
  ordered = [...sections.values()].sort((a, b) => a.order - b.order);
}

/** The registered panels in tab order. */
export function designSections(): readonly DesignSectionDefinition[] {
  return ordered;
}
