import {
  HtmlOpError,
  locate,
  removeAttribute,
  setAttribute,
  setText,
} from "@virta/render/html-ops";
import {
  ensureClass,
  MANAGED_CLASS_PREFIX,
  ManagedCssError,
  setDeclarations,
  type ManagedBreakpoints,
  type ManagedCssErrorCode,
} from "@virta/render/managed-css";
import { transact, type DocOrigin, type PageSourceDocAccessor } from "@virta/schema";
import { sourceUndo } from "../code/source-undo";
import type { HtmlOpErrorCode } from "@virta/render/html-ops";
import type { TextEdit } from "@virta/schema/vid";
import type * as Y from "yjs";

/*
 * The write path of the visual editor (04 · Visual editor). A Design tab panel describes what the
 * user changed as a `VisualEdit`; `applyVisualEdit` turns it into code in the page source:
 *
 * - `style` edits go to `managedCss` as `.virta-<vid>` declarations for the active breakpoint (base
 *   rules for the default one, its `@media` block otherwise), and the element gets the
 *   `virta-<vid>` class in `html` when it does not carry it yet.
 * - `text` and `attribute` edits go to `html` through the vid-addressed html ops.
 *
 * Each edit is one transaction over the texts it touches (one step of the shared `html` +
 * `managedCss` history of `sourceUndo`), with minimal text edits
 * so hand-written code around them is kept and peers merge cleanly. Nothing is written unless the
 * user holds the page lock and the source is writable (`canWrite` of `usePageLock`).
 */

/** One change made in a Design tab panel. New kinds of edit are added to this union. */
export type VisualEdit =
  /**
   * CSS declarations for the selected element at the active breakpoint. Property → value
   * (`"16px"`, `"var(--space-4)"`, optionally ending with `!important`); `null` removes the
   * declaration there.
   */
  | { type: "style"; decls: Readonly<Record<string, string | null>> }
  /**
   * Sets the text of an element whose content is text only (`computed.textOnly`). An element with
   * child elements in the source is rejected (`invalid-target`): its children are never replaced.
   */
  | { type: "text"; text: string }
  /**
   * Sets an attribute; `null` removes it. `data-vid` is refused. For `class` the managed
   * `virta-*` classes are always kept (see `withManagedClasses`).
   */
  | { type: "attribute"; name: string; value: string | null };

/** Where an edit is written: the selected element of a page, at a breakpoint. */
export type VisualTarget = {
  /** The page source document (`usePageSource().source`). */
  source: PageSourceDocAccessor;
  vid: string;
  /** Active breakpoint id (see `activeBreakpoint`). */
  breakpointId: string;
  /** The project breakpoints, as `readBreakpointSettings` returns them. */
  breakpoints: ManagedBreakpoints;
  /** The user holds the page lock and the source is writable (`usePageLock().canWrite`). */
  canWrite: boolean;
};

export type ApplyResult =
  /** The source changed. */
  | { status: "applied" }
  /** The source already said so: nothing was written. */
  | { status: "unchanged" }
  /** No page lock (or the source is not writable yet): nothing was written. */
  | { status: "locked" }
  /**
   * The edit cannot be written as asked: an invalid value or property, an element that is gone
   * or duplicated, a sheet that does not parse, a source that cannot be edited safely. Nothing
   * was written; `code` says why.
   */
  | { status: "rejected"; code: ManagedCssErrorCode | HtmlOpErrorCode };

type FieldEdits = { field: "html" | "managedCss"; edits: TextEdit[] };

/** Applies sorted, non-overlapping edits expressed against the text's current content. */
function applyTextEdits(text: Y.Text, edits: readonly TextEdit[]): void {
  for (const edit of [...edits].reverse()) {
    if (edit.deleteCount > 0) text.delete(edit.index, edit.deleteCount);
    if (edit.insert) text.insert(edit.index, edit.insert);
  }
}

function plan(target: VisualTarget, edit: VisualEdit): FieldEdits[] {
  const { source, vid } = target;
  const html = source.get("html");
  switch (edit.type) {
    case "style": {
      const css = setDeclarations(
        source.get("managedCss"),
        { vid, breakpoint: target.breakpointId, decls: edit.decls },
        target.breakpoints,
      );
      const writes = Object.values(edit.decls).some((value) => value !== null);
      const classed = writes ? ensureClass(html, vid) : { edits: [] };
      return [
        { field: "managedCss", edits: css.edits },
        { field: "html", edits: classed.edits },
      ];
    }
    case "text": {
      // The page source decides, not the rendered element: script may have changed its children.
      const element = locate(html).elements.get(vid);
      if (element?.node.childNodes.some((child) => "tagName" in child)) {
        throw new HtmlOpError("invalid-target", `${vid} has child elements`);
      }
      return [{ field: "html", edits: setText(html, vid, edit.text).edits }];
    }
    case "attribute": {
      let value = edit.value;
      if (edit.name.toLowerCase() === "class") {
        const current = locate(html)
          .elements.get(vid)
          ?.node.attrs.find((attr) => attr.name === "class")?.value;
        value = withManagedClasses(value ?? "", current ?? "");
      }
      const result =
        value === null
          ? removeAttribute(html, vid, edit.name)
          : setAttribute(html, vid, edit.name, value);
      return [{ field: "html", edits: result.edits }];
    }
  }
}

const splitClasses = (value: string) => value.split(/\s+/).filter((name) => name !== "");
const isManagedClass = (name: string) => name.startsWith(MANAGED_CLASS_PREFIX);

/**
 * The class attribute for classes the user typed: their own classes, followed by the managed
 * `virta-*` ones the element carries (typed managed names are ignored), so the visual editor's
 * styles stay attached whatever is typed. Null when nothing is left: the attribute goes.
 */
export function withManagedClasses(typed: string, current: string): string | null {
  const own = splitClasses(typed).filter((name) => !isManagedClass(name));
  const managed = splitClasses(current).filter(isManagedClass);
  const classes = [...own, ...managed];
  return classes.length === 0 ? null : classes.join(" ");
}

/**
 * Writes `edit` for the target element in one transaction with `origin` (default `user`), or
 * nothing at all: without the lock, when the source already says so, or when the edit is
 * rejected. Every text change is computed before the first one is written.
 */
export function applyVisualEdit(
  target: VisualTarget,
  edit: VisualEdit,
  origin: DocOrigin = "user",
): ApplyResult {
  if (!target.canWrite) return { status: "locked" };
  let changes: FieldEdits[];
  try {
    changes = plan(target, edit).filter((change) => change.edits.length > 0);
  } catch (error) {
    if (error instanceof ManagedCssError || error instanceof HtmlOpError) {
      return { status: "rejected", code: error.code };
    }
    throw error;
  }
  if (changes.length === 0) return { status: "unchanged" };
  // The history exists before the first edit, so it is undoable before any code editor opened.
  sourceUndo(target.source.text("html"));
  transact(target.source.doc, origin, () => {
    for (const change of changes) applyTextEdits(target.source.text(change.field), change.edits);
  });
  return { status: "applied" };
}
