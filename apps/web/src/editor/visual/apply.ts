import {
  detach,
  duplicate,
  HtmlOpError,
  insert,
  locate,
  moveDown,
  moveTo,
  moveUp,
  remove,
  removeAttribute,
  setAttribute,
  setText,
  wrap,
  type HtmlOpErrorCode,
  type HtmlOpResult,
  type LocatedTree,
} from "@virta/render/html-ops";
import {
  breakpointMedia,
  ensureClass,
  MANAGED_CLASS_PREFIX,
  managedClassName,
  ManagedCssError,
  readDeclarations,
  setDeclarations,
  type ManagedBreakpoints,
  type ManagedCssErrorCode,
} from "@virta/render/managed-css";
import {
  applyTailwindDeclarations,
  breakpointVariant,
  expandDeclaration,
  longhandsOf,
  type TailwindTheme,
} from "@virta/render/tailwind-classes";
import {
  replaceInstanceTag,
  transact,
  type ComponentSourceDocAccessor,
  type DocOrigin,
  type PageSourceDocAccessor,
} from "@virta/schema";
import { sourceUndo } from "../code/source-undo";
import { instanceExpander } from "./instance-model";
import { fitsIn } from "./structure";
import type { FrameComponentDefinition } from "@virta/render/components";
import type { TextEdit } from "@virta/schema/vid";
import type * as Y from "yjs";

/*
 * The write path of the visual editor (04 · Visual editor). A Design tab panel describes what the
 * user changed as a `VisualEdit`; `applyVisualEdit` turns it into code in the page source:
 *
 * - `style` edits go to `managedCss` as `.virta-<vid>` declarations for the active breakpoint (base
 *   rules for the default one, its `@media` block otherwise), and the element gets the
 *   `virta-<vid>` class in `html` when it does not carry it yet. In Tailwind mode
 *   (`writeTailwind`) they become utility classes of the element in `html` instead.
 * - `text` and `attribute` edits go to `html` through the vid-addressed html ops.
 * - Structure edits (`insert`, `duplicate`, `remove`, `wrap`, `move`, `moveTo`) change the tree
 *   in `html` through the same ops: moved elements keep their vids, new ones get theirs.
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
  | { type: "attribute"; name: string; value: string | null }
  /** Inserts markup (complete elements, without vids) right after the element. */
  | { type: "insert"; markup: string }
  /**
   * Inserts markup as the last child of the element; after it when the element cannot take it
   * (a void or text-only element, a parent whose content model refuses it).
   */
  | { type: "insertInto"; markup: string }
  /** Inserts a copy of the element right after it; the copy gets new vids. */
  | { type: "duplicate" }
  /** Removes the element with its content. */
  | { type: "remove" }
  /** Wraps the element in a new `<tag>` container. */
  | { type: "wrap"; tag: string }
  /** Swaps the element with its previous or next sibling element. */
  | { type: "move"; direction: "up" | "down" }
  /**
   * Moves the element under `parent` (`null`: the body) to `index`, counted among the parent's
   * children once the element is taken out (see `moveTo` of the html ops).
   */
  | { type: "moveTo"; parent: string | null; index: number }
  /**
   * Replaces the component instance with its expanded HTML (see `detach` of the html ops):
   * `definitions` are the components the page renders with. The master's managed rules for the
   * expanded elements are copied to their page vids at every breakpoint.
   */
  | {
      type: "detach";
      definitions: readonly FrameComponentDefinition[];
      /**
       * An edit held for an element the instance expands to (07 · Edit from instance), written
       * in the same step to the element that the template element `templateVid` becomes.
       */
      follow?: { templateVid: string; edit: VisualEdit };
    }
  /**
   * Moves the instance to another component: its start and end tags become `tag`, attributes and
   * children stay (07 · Edit from instance, "Create new component").
   */
  | { type: "retag"; tag: string };

/**
 * The texts a visual edit writes: a page source, or a component master seen through
 * `masterSource` (its template as `html`, its css as `managedCss`).
 */
export type VisualSource = {
  doc: PageSourceDocAccessor["doc"];
  text: (field: "html" | "managedCss") => Y.Text;
  get: (field: "html" | "managedCss") => string;
};

/**
 * A component master as a `VisualSource` (07 · Edit from instance, "Apply to component"): edits
 * address the template's elements by their template vid, styles go to the master css as
 * `.virta-<template vid>` rules, which the master carries to every instance.
 */
export function masterSource(master: ComponentSourceDocAccessor): VisualSource {
  const field = (name: "html" | "managedCss") => (name === "html" ? "template" : "css");
  return {
    doc: master.doc,
    text: (name) => master.text(field(name)),
    get: (name) => master.get(field(name)),
  };
}

/** Where an edit is written: the selected element of a page, at a breakpoint. */
export type VisualTarget = {
  /** The page source document (`usePageSource().source`), or a master (`masterSource`). */
  source: VisualSource;
  vid: string;
  /** Active breakpoint id (see `activeBreakpoint`). */
  breakpointId: string;
  /** The project breakpoints, as `readBreakpointSettings` returns them. */
  breakpoints: ManagedBreakpoints;
  /** The user holds the page lock and the source is writable (`usePageLock().canWrite`). */
  canWrite: boolean;
  /**
   * Style edits become Tailwind utility classes on the element instead of managed CSS
   * (`readVisualEditorSettings().writesTailwind`).
   */
  writeTailwind?: boolean;
  /** Names the project's Tailwind imports define (`tailwindTheme`), to read their utilities. */
  tailwindTheme?: TailwindTheme;
};

export type ApplyResult =
  /**
   * The source changed. `created` lists the vids of the elements a structure edit added (the
   * inserted element, the copy, the wrapper), in document order.
   */
  | {
      status: "applied";
      created?: readonly string[];
      /**
       * Where a detach wrote its `follow` edit: the vid of the element it went to, and whether
       * it could be written there (the detach is written either way).
       */
      followed?: Followed;
    }
  /** The source already said so: nothing was written. */
  | { status: "unchanged" }
  /** No page lock (or the source is not writable yet): nothing was written. */
  | { status: "locked" }
  /**
   * An edit of an element a component instance expands to waits for the user to choose where it
   * goes (07 · Edit from instance): nothing was written yet.
   */
  | { status: "held" }
  /**
   * The edit cannot be written as asked: an invalid value or property, an element that is gone
   * or duplicated, a sheet that does not parse, a source that cannot be edited safely. Nothing
   * was written; `code` says why.
   */
  | { status: "rejected"; code: ManagedCssErrorCode | HtmlOpErrorCode };

const STRUCTURE_EDITS: ReadonlySet<VisualEdit["type"]> = new Set([
  "insert",
  "insertInto",
  "duplicate",
  "remove",
  "wrap",
  "move",
  "moveTo",
  "detach",
  "retag",
]);

type FieldEdits = { field: "html" | "managedCss"; edits: TextEdit[] };

/** Applies sorted, non-overlapping edits expressed against the text's current content. */
function applyTextEdits(text: Y.Text, edits: readonly TextEdit[]): void {
  for (const edit of [...edits].reverse()) {
    if (edit.deleteCount > 0) text.delete(edit.index, edit.deleteCount);
    if (edit.insert) text.insert(edit.index, edit.insert);
  }
}

/** Where an element sits in the page source: its parent (`null`: the body) and sibling vids. */
export type Placement = { parent: string | null; siblings: readonly string[]; index: number };

/** The tag of `vid` in a located tree, `null` standing for the body. */
const tagOf = (tree: LocatedTree, vid: string | null): string | null =>
  vid === null ? null : (tree.elements.get(vid)?.tagName ?? null);

/** The vids of an element and of every element inside it, in document order. */
function subtree(tree: LocatedTree, vid: string): string[] {
  const result: string[] = [];
  const visit = (at: string) => {
    result.push(at);
    for (const child of tree.elements.get(at)?.children ?? []) visit(child);
  };
  visit(vid);
  return result;
}

/** The first tag name of inserted markup, lowercase; null when it starts with text. */
const markupTag = (markup: string): string | null =>
  /^\s*<([A-Za-z][\w-]*)/.exec(markup)?.[1]?.toLowerCase() ?? null;

/** Refuses a child the content model of its new parent does not take (see `fitsIn`). */
function assertFits(parent: string | null, child: string | null, code: HtmlOpErrorCode) {
  if (child !== null && !fitsIn(parent, child)) {
    throw new HtmlOpError(code, `<${child}> cannot go in <${parent ?? "body"}>`);
  }
}

/**
 * A duplicate whose copy (and every element inside it) has styles of its own: the managed class
 * `virta-<vid>` each copied element carried becomes `virta-<its new vid>`, and the managed rules
 * of the original element are cloned for the copy at every breakpoint, so editing either one
 * later leaves the other as it is.
 */
function duplicateWithStyles(target: VisualTarget, html: string): Plan {
  const result = duplicate(html, target.vid);
  const copy = result.created[0];
  if (copy === undefined) return structural(result);
  const originals = subtree(locate(html), target.vid);
  const copies = subtree(locate(result.html), copy);
  if (originals.length !== copies.length) {
    throw new HtmlOpError("unsafe-edit", "The copy does not match the original");
  }
  const changes: FieldEdits[] = [{ field: "html", edits: result.edits }];
  let next = result.html;
  let css = target.source.get("managedCss");
  originals.forEach((original, i) => {
    const vid = copies[i]!;
    const from = managedClassName(original);
    const classes =
      locate(next)
        .elements.get(vid)
        ?.node.attrs.find((attr) => attr.name === "class" && !attr.prefix)
        ?.value.split(/\s+/)
        .filter((name) => name !== "") ?? [];
    if (!classes.includes(from)) return;
    const to = managedClassName(vid);
    const renamed = setAttribute(
      next,
      vid,
      "class",
      classes.map((name) => (name === from ? to : name)).join(" "),
    );
    changes.push({ field: "html", edits: renamed.edits });
    next = renamed.html;
    for (const breakpoint of target.breakpoints.breakpoints) {
      const decls = readDeclarations(css, original, breakpoint.id, target.breakpoints);
      if (Object.keys(decls).length === 0) continue;
      const cloned = setDeclarations(
        css,
        { vid, breakpoint: breakpoint.id, decls },
        target.breakpoints,
      );
      changes.push({ field: "managedCss", edits: cloned.edits });
      css = cloned.css;
    }
  });
  return { changes, created: result.created };
}

/** Managed declarations in a master's CSS; none when it does not parse (written by hand). */
function masterDeclarations(
  css: string,
  vid: string,
  breakpoint: string,
  breakpoints: ManagedBreakpoints,
): Record<string, string> {
  try {
    return readDeclarations(css, vid, breakpoint, breakpoints);
  } catch (error) {
    if (error instanceof ManagedCssError) return {};
    throw error;
  }
}

/**
 * A detach whose expanded elements keep the styles the master gave them: the master's
 * `.virta-<template vid>` rules are copied to the page vid of each element at every breakpoint.
 * The outer element keeps the host's own rules; the master's root rules only add what they lack.
 */
function detachWithStyles(
  target: VisualTarget,
  html: string,
  definitions: readonly FrameComponentDefinition[],
  follow?: { templateVid: string; edit: VisualEdit },
): Plan {
  const tag = locate(html).elements.get(target.vid)?.tagName;
  const result = detach(html, target.vid, instanceExpander(definitions));
  const changes: FieldEdits[] = [{ field: "html", edits: result.edits }];
  const masterCss = definitions.find((definition) => definition.tag === tag)?.css ?? "";
  let css = target.source.get("managedCss");
  for (const { from, to } of result.managed) {
    for (const breakpoint of target.breakpoints.breakpoints) {
      const master = masterDeclarations(masterCss, from, breakpoint.id, target.breakpoints);
      const own =
        to === target.vid ? readDeclarations(css, to, breakpoint.id, target.breakpoints) : {};
      const decls = Object.fromEntries(
        Object.entries(master).filter(([property]) => own[property] === undefined),
      );
      if (Object.keys(decls).length === 0) continue;
      const cloned = setDeclarations(
        css,
        { vid: to, breakpoint: breakpoint.id, decls },
        target.breakpoints,
      );
      changes.push({ field: "managedCss", edits: cloned.edits });
      css = cloned.css;
    }
  }
  const created = result.created.length > 0 ? { created: result.created } : {};
  if (!follow) return { changes, ...created };
  const vid = result.parts.find((part) => part.templateVid === follow.templateVid)?.vid;
  if (vid === undefined)
    return { changes, ...created, followed: { vid: target.vid, applied: false } };
  // The edit is planned on the detached texts, and written after the detach in the same step.
  const after = { html: result.html, managedCss: css };
  const detached: VisualSource = {
    doc: target.source.doc,
    text: (field) => target.source.text(field),
    get: (field) => after[field],
  };
  try {
    const planned = plan({ ...target, source: detached, vid }, follow.edit);
    return {
      changes: [...changes, ...planned.changes],
      ...created,
      followed: { vid, applied: true },
    };
  } catch (error) {
    if (!(error instanceof ManagedCssError || error instanceof HtmlOpError)) throw error;
    return { changes, ...created, followed: { vid, applied: false } };
  }
}

/**
 * The placement of the element carrying `vid` in `html`; throws `HtmlOpError` (`unknown-vid`,
 * `duplicate-vid`) when no single element carries it.
 */
export function placementOf(html: string, vid: string): Placement {
  const tree = locate(html);
  if (tree.duplicates.has(vid)) throw new HtmlOpError("duplicate-vid", `Duplicate vid: ${vid}`);
  const element = tree.elements.get(vid);
  if (!element) throw new HtmlOpError("unknown-vid", `Unknown vid: ${vid}`);
  const siblings =
    element.parent === null ? tree.roots : (tree.elements.get(element.parent)?.children ?? []);
  return { parent: element.parent, siblings, index: siblings.indexOf(vid) };
}

type Followed = { vid: string; applied: boolean };

type Plan = { changes: FieldEdits[]; created?: readonly string[]; followed?: Followed };

/** A structure edit: one html op, whose new elements are reported. */
function structural(result: HtmlOpResult): Plan {
  return {
    changes: [{ field: "html", edits: result.edits }],
    ...(result.created.length > 0 && { created: result.created }),
  };
}

function plan(target: VisualTarget, edit: VisualEdit): Plan {
  const { source, vid } = target;
  const html = source.get("html");
  switch (edit.type) {
    case "insert": {
      const { parent, index } = placementOf(html, vid);
      assertFits(tagOf(locate(html), parent), markupTag(edit.markup), "invalid-html");
      return structural(insert(html, parent, index + 1, edit.markup));
    }
    case "insertInto": {
      const tree = locate(html);
      const element = tree.elements.get(vid);
      const child = markupTag(edit.markup);
      if (element && (child === null || fitsIn(element.tagName, child))) {
        try {
          return structural(insert(html, vid, element.children.length, edit.markup));
        } catch (error) {
          if (!(error instanceof HtmlOpError) || error.code !== "invalid-target") throw error;
        }
      }
      const { parent, index } = placementOf(html, vid);
      assertFits(tagOf(tree, parent), child, "invalid-html");
      return structural(insert(html, parent, index + 1, edit.markup));
    }
    case "duplicate":
      return duplicateWithStyles(target, html);
    case "detach":
      return detachWithStyles(target, html, edit.definitions, edit.follow);
    case "retag": {
      const edits = replaceInstanceTag(html, vid, edit.tag);
      if (!edits) throw new HtmlOpError("unsafe-edit", `Cannot rename the tags of ${vid}`);
      return { changes: [{ field: "html", edits }] };
    }
    case "remove":
      return structural(remove(html, vid));
    case "wrap": {
      const tree = locate(html);
      const element = tree.elements.get(vid);
      if (element) {
        assertFits(tagOf(tree, element.parent), edit.tag, "invalid-target");
        assertFits(edit.tag, element.tagName, "invalid-target");
      }
      return structural(wrap(html, vid, edit.tag));
    }
    case "move":
      return structural(edit.direction === "up" ? moveUp(html, vid) : moveDown(html, vid));
    case "moveTo": {
      const tree = locate(html);
      assertFits(tagOf(tree, edit.parent), tagOf(tree, vid), "invalid-target");
      return structural(moveTo(html, vid, edit.parent, edit.index));
    }
    case "style": {
      if (target.writeTailwind) {
        return tailwindStyle(target, html, source.get("managedCss"), edit.decls);
      }
      const css = setDeclarations(
        source.get("managedCss"),
        { vid, breakpoint: target.breakpointId, decls: edit.decls },
        target.breakpoints,
      );
      const writes = Object.values(edit.decls).some((value) => value !== null);
      const classed = writes ? ensureClass(html, vid) : { edits: [] };
      return {
        changes: [
          { field: "managedCss", edits: css.edits },
          { field: "html", edits: classed.edits },
        ],
      };
    }
    case "text": {
      // The page source decides, not the rendered element: script may have changed its children.
      const element = locate(html).elements.get(vid);
      if (element?.node.childNodes.some((child) => "tagName" in child)) {
        throw new HtmlOpError("invalid-target", `${vid} has child elements`);
      }
      return { changes: [{ field: "html", edits: setText(html, vid, edit.text).edits }] };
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
      return { changes: [{ field: "html", edits: result.edits }] };
    }
  }
}

/**
 * A style edit in Tailwind mode: the element's utility classes for the active breakpoint change
 * (`[@media(max-width:390px)]:` for a narrower one, see `breakpointVariant`); its other classes
 * are kept. The same properties leave the element's managed rule at that breakpoint, in the same
 * transaction, so the class is what renders (see `clearManaged`).
 */
function tailwindStyle(
  target: VisualTarget,
  html: string,
  managedCss: string,
  decls: Readonly<Record<string, string | null>>,
): Plan {
  const element = locate(html).elements.get(target.vid);
  if (!element) throw new HtmlOpError("unknown-vid", `Unknown vid: ${target.vid}`);
  const current =
    element.node.attrs.find((attr) => attr.name === "class" && !attr.prefix)?.value ?? "";
  const variant = breakpointVariant(breakpointMedia(target.breakpointId, target.breakpoints));
  const next = applyTailwindDeclarations(current, decls, variant, target.tailwindTheme);
  const changes: FieldEdits[] = [];
  if (next !== current) {
    const result =
      next === ""
        ? removeAttribute(html, target.vid, "class")
        : setAttribute(html, target.vid, "class", next);
    changes.push({ field: "html", edits: result.edits });
  }
  const css = clearManaged(managedCss, target, Object.keys(decls));
  if (css) changes.push({ field: "managedCss", edits: css });
  return { changes };
}

/**
 * Edits that take the written properties out of the element's managed rule at the target
 * breakpoint: the properties, their longhands, and a shorthand that covers one of them, whose
 * other sides are spelled out so they keep their value (`padding: 16px` with `padding-left`
 * written → `padding-top`, `-right`, `-bottom: 16px`). A shorthand that cannot be split stays.
 * Null when the rule has none of them, or the sheet does not parse (left to the code editor).
 */
function clearManaged(
  managedCss: string,
  target: VisualTarget,
  properties: readonly string[],
): TextEdit[] | null {
  const managed = readDeclarations(managedCss, target.vid, target.breakpointId, target.breakpoints);
  if (!managed) return null;
  const covered = new Set(properties.flatMap((property) => [property, ...longhandsOf(property)]));
  const changes: Record<string, string | null> = {};
  for (const property of covered) {
    if (managed[property] !== undefined) changes[property] = null;
  }
  for (const [property, raw] of Object.entries(managed)) {
    const longhands = longhandsOf(property);
    if (covered.has(property) || !longhands.some((longhand) => covered.has(longhand))) continue;
    const important = /\s*!important\s*$/i.exec(raw);
    const value = important ? raw.slice(0, important.index) : raw;
    const sides = expandDeclaration(property, value);
    if (!sides) continue;
    changes[property] = null;
    for (const [longhand, side] of Object.entries(sides)) {
      if (covered.has(longhand) || managed[longhand] !== undefined) continue;
      changes[longhand] = important ? `${side} !important` : side;
    }
  }
  if (Object.keys(changes).length === 0) return null;
  return setDeclarations(
    managedCss,
    { vid: target.vid, breakpoint: target.breakpointId, decls: changes },
    target.breakpoints,
  ).edits;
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
  let created: readonly string[] | undefined;
  let followed: Followed | undefined;
  try {
    const planned = plan(target, edit);
    changes = planned.changes.filter((change) => change.edits.length > 0);
    created = planned.created;
    followed = planned.followed;
  } catch (error) {
    if (error instanceof ManagedCssError || error instanceof HtmlOpError) {
      return { status: "rejected", code: error.code };
    }
    throw error;
  }
  if (changes.length === 0) return { status: "unchanged" };
  // The history exists before the first edit, so it is undoable before any code editor opened.
  const history = sourceUndo(target.source.text("html"));
  // A structure edit is a step of its own, never merged with a quick edit before or after it.
  const separate = STRUCTURE_EDITS.has(edit.type);
  if (separate) history.manager.stopCapturing();
  transact(target.source.doc, origin, () => {
    for (const change of changes) applyTextEdits(target.source.text(change.field), change.edits);
  });
  if (separate) history.manager.stopCapturing();
  return {
    status: "applied",
    ...(created && { created }),
    ...(followed && { followed }),
  };
}
