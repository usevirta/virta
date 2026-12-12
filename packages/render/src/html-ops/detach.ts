import { newVid } from "@virta/schema";
import { applyEdits, isValidVid, VID_ATTRIBUTE, vidsInText } from "@virta/schema/vid";
import { defaultTreeAdapter, html as htmlSpec, parseFragment, serializeOuter } from "parse5";
import { MANAGED_CLASS_PREFIX } from "../managed-css";
import { bodyContext, HtmlOpError, locate, locateVid } from "./locate";
import type { HtmlOpOptions, HtmlOpResult } from "./ops";
import type { DefaultTreeAdapterTypes } from "parse5";

type Element = DefaultTreeAdapterTypes.Element;
type ChildNode = DefaultTreeAdapterTypes.ChildNode;
type ParentNode = DefaultTreeAdapterTypes.ParentNode;
type Attribute = Element["attrs"][number];

/** Marker the component engine puts on expanded elements; its value is their template vid. */
const PART_ATTRIBUTE = "data-virta-part";

/** An instance expanded one level by the component engine, with part markers. */
export interface InstanceExpansion {
  /**
   * The instance source expanded (`expandHtml` with markers, shallow): the host element with the
   * rendered template, slotted children in place, expanded elements marked `data-virta-part`.
   */
  html: string;
  encapsulation: "light" | "shadow";
  /** Prop and variant names of the component: host attributes dropped by the detach. */
  attributes: ReadonlySet<string>;
}

/**
 * Expands the instance whose source (the host element and its content) is given; null when
 * `tag` is not a component the page renders.
 */
export type ExpandInstance = (instance: { tag: string; html: string }) => InstanceExpansion | null;

/*
 * Detach (07 · Edit from instance): an instance of a component becomes the HTML it expands to,
 * with no link to the master left. Only the instance itself is expanded: instances of other
 * components in its template or its slotted content stay instances.
 *
 * - The expanded elements become page elements. Each keeps the vid it had in the render (derived
 *   from the host vid and its template vid, so snapshots and flows that target it keep working)
 *   unless the page uses it already; elements without one get a new vid. Nothing inside a
 *   `<template>` (a declarative shadow root) carries a vid.
 * - The host vid stays on the outer element: the template's only root element when it renders
 *   exactly one (the host's own attributes merged into it), a `<div>` around the expansion
 *   otherwise, and always for shadow DOM components (it holds the declarative shadow root).
 * - Prop and variant attributes of the host are dropped; its other attributes stay.
 * - A managed class `virta-<template vid>` the master gave an element becomes the managed class
 *   of its page vid; `managed` lists them so the caller copies the master's rules.
 * - Slotted children are kept as they are, vids included.
 */

export interface DetachResult extends HtmlOpResult {
  /** Expanded elements by their template vid: the page vid each one has after the detach. */
  parts: { templateVid: string; vid: string }[];
  /**
   * Managed classes renamed: `.virta-<from>` rules of the master CSS (from = template vid) now
   * belong to `.virta-<to>` in the page. The outer element (`to` = host vid) is listed too when
   * its template root carried one.
   */
  managed: { from: string; to: string }[];
}

const isElement = (node: ChildNode): node is Element => "tagName" in node;
const attribute = (element: Element, name: string) =>
  element.attrs.find((attr) => !attr.prefix && attr.name === name);
const isBlank = (node: ChildNode) =>
  node.nodeName === "#comment" ||
  (node.nodeName === "#text" && /^[ \t\n\f\r]*$/.test((node as { value: string }).value));

function setAttr(element: Element, name: string, value: string | null): void {
  const index = element.attrs.findIndex((attr) => !attr.prefix && attr.name === name);
  if (value === null) {
    if (index !== -1) element.attrs.splice(index, 1);
  } else if (index === -1) {
    element.attrs.push({ name, value });
  } else {
    element.attrs[index] = { name, value };
  }
}

const splitClasses = (value: string | undefined) =>
  (value ?? "").split(/\s+/).filter((name) => name !== "");

/** Renames the managed class of template vid `from` to the one of page vid `to`; true if present. */
function renameManaged(element: Element, from: string, to: string): boolean {
  const classes = splitClasses(attribute(element, "class")?.value);
  const old = `${MANAGED_CLASS_PREFIX}${from}`;
  if (!classes.includes(old)) return false;
  const next = `${MANAGED_CLASS_PREFIX}${to}`;
  setAttr(
    element,
    "class",
    classes
      .map((name) => (name === old ? next : name))
      .filter((n, i, a) => a.indexOf(n) === i)
      .join(" "),
  );
  return true;
}

/** Elements under `parent`, template contents included, with whether they are inside one. */
function* elementsUnder(parent: ParentNode, inTemplate = false): Generator<[Element, boolean]> {
  for (const child of parent.childNodes) {
    if (!isElement(child)) continue;
    yield [child, inTemplate];
    if (child.tagName === "template" && child.namespaceURI === htmlSpec.NS.HTML) {
      yield* elementsUnder(
        defaultTreeAdapter.getTemplateContent(child as DefaultTreeAdapterTypes.Template),
        true,
      );
    } else {
      yield* elementsUnder(child, inTemplate);
    }
  }
}

/**
 * Replaces the instance carrying `vid` with its expanded HTML (see above), as `expand` (the
 * component engine with the components the page renders) gives it. Fails with `invalid-target`
 * when the element is not an instance, `unsafe-edit` when its source cannot be rewritten safely.
 */
export function detach(
  html: string,
  vid: string,
  expand: ExpandInstance,
  options: HtmlOpOptions = {},
): DetachResult {
  const tree = locate(html);
  const element = locateVid(tree, vid);
  const expansion =
    element.namespace === htmlSpec.NS.HTML
      ? expand({ tag: element.tagName, html: html.slice(element.start, element.end) })
      : null;
  if (!expansion) {
    throw new HtmlOpError("invalid-target", `<${element.tagName}> is not a component instance`);
  }
  if (!element.editable) {
    throw new HtmlOpError("unsafe-edit", `Element ${vid} cannot be edited safely`);
  }
  const fragment = parseFragment(bodyContext(), expansion.html, { scriptingEnabled: true });
  const host = fragment.childNodes.find(isElement);
  if (!host || host.tagName !== element.tagName) {
    throw new HtmlOpError("unsafe-edit", "The instance did not expand as expected");
  }

  const generate = options.generateVid ?? newVid;
  const taken = vidsInText(html);
  const fresh = () => {
    for (;;) {
      const next = generate();
      if (!taken.has(next)) return next;
    }
  };
  const parts: DetachResult["parts"] = [];
  const managed: DetachResult["managed"] = [];
  const pageVids: string[] = [];
  const internals = new Set<Element>();
  for (const [node, inTemplate] of elementsUnder(host)) {
    const part = attribute(node, PART_ATTRIBUTE);
    if (part === undefined) continue;
    internals.add(node);
    setAttr(node, PART_ATTRIBUTE, null);
    const templateVid = isValidVid(part.value) ? part.value : null;
    if (inTemplate) {
      setAttr(node, VID_ATTRIBUTE, null);
      continue;
    }
    const derived = attribute(node, VID_ATTRIBUTE)?.value;
    const own =
      derived !== undefined && isValidVid(derived) && !taken.has(derived) ? derived : fresh();
    taken.add(own);
    setAttr(node, VID_ATTRIBUTE, own);
    pageVids.push(own);
    if (templateVid === null) continue;
    parts.push({ templateVid, vid: own });
    if (renameManaged(node, templateVid, own)) managed.push({ from: templateVid, to: own });
  }
  const hostAttrs: Attribute[] = host.attrs.filter(
    (attr) => attr.prefix || (attr.name !== VID_ATTRIBUTE && !expansion.attributes.has(attr.name)),
  );
  const content = host.childNodes.filter((node) => !isBlank(node));
  const [only] = content;
  let outer: Element;
  if (
    expansion.encapsulation === "light" &&
    content.length === 1 &&
    only !== undefined &&
    isElement(only) &&
    internals.has(only) &&
    only.namespaceURI === htmlSpec.NS.HTML
  ) {
    outer = only;
    const rootVid = attribute(outer, VID_ATTRIBUTE)?.value ?? "";
    const rootPart = parts.find((part) => part.vid === rootVid);
    pageVids.splice(pageVids.indexOf(rootVid), 1);
    taken.delete(rootVid);
    if (rootPart) {
      parts.splice(parts.indexOf(rootPart), 1, { templateVid: rootPart.templateVid, vid });
      const entry = managed.find((m) => m.to === rootVid);
      if (entry) {
        entry.to = vid;
        renameManaged(outer, rootVid, vid);
      }
    }
    setAttr(outer, VID_ATTRIBUTE, null);
    for (const attr of hostAttrs) {
      const current = attr.prefix ? undefined : attribute(outer, attr.name);
      if (attr.name === "class" && current) {
        const classes = [...splitClasses(current.value), ...splitClasses(attr.value)];
        setAttr(outer, "class", classes.filter((n, i, a) => a.indexOf(n) === i).join(" "));
      } else if (attr.name === "style" && current && current.value.trim() !== "") {
        setAttr(outer, "style", `${current.value.trim().replace(/;?$/, ";")} ${attr.value.trim()}`);
      } else if (attr.prefix) {
        outer.attrs.push({ ...attr });
      } else {
        setAttr(outer, attr.name, attr.value);
      }
    }
    setAttr(outer, VID_ATTRIBUTE, vid);
  } else {
    outer = defaultTreeAdapter.createElement("div", htmlSpec.NS.HTML, [
      ...hostAttrs.map((attr) => ({ ...attr })),
      { name: VID_ATTRIBUTE, value: vid },
    ]);
    for (const child of [...host.childNodes]) {
      defaultTreeAdapter.detachNode(child);
      defaultTreeAdapter.appendChild(outer, child);
    }
  }

  const insert = serializeOuter(outer);
  const edits = [{ index: element.start, deleteCount: element.end - element.start, insert }];
  const next = applyEdits(html, edits);
  const after = locate(next);
  const placed = after.elements.get(vid);
  if (
    !placed ||
    placed.parent !== element.parent ||
    [vid, ...pageVids].some((v) => after.duplicates.has(v) || !after.elements.has(v))
  ) {
    throw new HtmlOpError("unsafe-edit", "The expanded instance does not parse in place");
  }
  return { html: next, edits, created: pageVids, parts, managed };
}
