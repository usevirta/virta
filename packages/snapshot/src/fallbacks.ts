import {
  accessibleName,
  countByRole,
  countByText,
  normalizeText,
  resolveTarget,
  roleOf,
} from "./resolve";
import type { Target, TargetFallback, Vid } from "@virta/schema";

/*
 * Targets of recorded actions (05 · Recorder): the element's vid plus fallbacks generated at
 * recording time, used only when the vid no longer resolves (05 · Target resolution). An element
 * without a vid (created by the page's js) gets a fallback-only target. Role + name and text are
 * kept only when they designate this element and no other (so a reordered list cannot make them
 * pick a sibling ahead of a still valid selector); the CSS selector always matches exactly it.
 */

const VID_PATTERN = /^[0-9a-z]{8}$/;
/** Longer texts are not used as a fallback: they change too easily and match too little. */
export const MAX_FALLBACK_TEXT_LENGTH = 120;
/** Longer accessible names are not used as a fallback either. */
export const MAX_FALLBACK_NAME_LENGTH = 200;

/** The element's own vid, if it has a valid one. */
export function vidOf(element: Element): Vid | null {
  const vid = element.getAttribute("data-vid");
  return vid !== null && VID_PATTERN.test(vid) ? (vid as Vid) : null;
}

/** True when `fallback` alone resolves to `element`. */
function findsIt(element: Element, fallback: TargetFallback): boolean {
  return resolveTarget(element.ownerDocument, { fallback })?.element === element;
}

function nthOfType(element: Element): number {
  let index = 1;
  for (
    let sibling = element.previousElementSibling;
    sibling;
    sibling = sibling.previousElementSibling
  ) {
    if (sibling.localName === element.localName) index++;
  }
  return index;
}

/** The step of a selector path for one element: a unique id, else its tag and position. */
function step(element: Element, unique: (selector: string) => boolean): string {
  const id = element.id;
  if (id) {
    const byId = `#${CSS.escape(id)}`;
    if (unique(byId)) return byId;
  }
  return `${CSS.escape(element.localName)}:nth-of-type(${nthOfType(element)})`;
}

/**
 * A CSS selector matching exactly `element` (and nothing else) in its document: the shortest
 * chain of ids and `tag:nth-of-type()` steps, from the element up, that is unique. Vids are not
 * used: the selector serves when the vid is gone. Null for an element outside the document.
 */
export function uniqueSelector(element: Element): string | null {
  const doc = element.ownerDocument;
  if (!element.isConnected || element.getRootNode() !== doc) return null;
  const unique = (selector: string) => {
    const found = doc.querySelectorAll(selector);
    return found.length === 1 && found[0] === element;
  };
  const steps: string[] = [];
  for (let current: Element | null = element; current; current = current.parentElement) {
    steps.unshift(step(current, (selector) => doc.querySelectorAll(selector).length === 1));
    const selector = steps.join(" > ");
    if (unique(selector)) return selector;
    if (current === doc.documentElement) break;
  }
  return null;
}

/**
 * Fallbacks for `element`: its role and accessible name, its normalized visible text (each only
 * when it designates this element alone) and a unique CSS selector. Undefined when there is none.
 */
export function fallbacksFor(element: Element): TargetFallback | undefined {
  const doc = element.ownerDocument;
  const fallback: TargetFallback = {};
  const role = roleOf(element);
  const name = accessibleName(element);
  if (
    role !== null &&
    name !== "" &&
    name.length <= MAX_FALLBACK_NAME_LENGTH &&
    countByRole(doc, role, name) === 1 &&
    findsIt(element, { role, name })
  ) {
    fallback.role = role;
    fallback.name = name;
  }
  const text = normalizeText(element instanceof HTMLElement ? element.innerText : "");
  if (
    text !== "" &&
    text.length <= MAX_FALLBACK_TEXT_LENGTH &&
    countByText(doc, text) === 1 &&
    findsIt(element, { text })
  ) {
    fallback.text = text;
  }
  const css = uniqueSelector(element);
  if (css !== null) fallback.css = css;
  return Object.keys(fallback).length > 0 ? fallback : undefined;
}

/**
 * The target of a recorded action on `element`: its vid and fallbacks, or its fallbacks alone
 * when it has no vid. Null when it has neither (an element outside the document).
 */
export function targetFor(element: Element): Target | null {
  const fallback = fallbacksFor(element);
  const vid = vidOf(element);
  if (vid !== null) return fallback ? { vid, fallback } : { vid };
  return fallback ? { fallback } : null;
}
