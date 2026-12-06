import type { KnownAction, Modifier } from "@virta/schema";

/** The fields of an action besides its type and target. */
export type ActionOptions<T extends KnownAction["t"]> = Omit<
  Extract<KnownAction, { t: T }>,
  "t" | "target"
>;

export function modifierFlags(modifiers: readonly Modifier[] = []) {
  return {
    shiftKey: modifiers.includes("shift"),
    altKey: modifiers.includes("alt"),
    ctrlKey: modifiers.includes("ctrl"),
    metaKey: modifiers.includes("meta"),
  };
}

/**
 * Dispatches a synthetic mouse or pointer event at the centre of the element. Enter and leave
 * events do not bubble, as in a real browser. Returns false when a listener cancelled it.
 */
export function firePointer(element: Element, type: string, init: PointerEventInit = {}): boolean {
  const rect = element.getBoundingClientRect();
  const boundary = type.endsWith("enter") || type.endsWith("leave");
  const full: PointerEventInit = {
    bubbles: !boundary,
    cancelable: !boundary,
    composed: true,
    view: element.ownerDocument.defaultView,
    clientX: rect.left + rect.width / 2,
    clientY: rect.top + rect.height / 2,
    ...init,
  };
  const event =
    type.startsWith("mouse") || type === "dblclick"
      ? new MouseEvent(type, full)
      : new PointerEvent(type, { pointerId: 1, pointerType: "mouse", isPrimary: true, ...full });
  return element.dispatchEvent(event);
}

const pointerOver = new WeakMap<Document, Element>();

/** Forgets which element the virtual pointer is over. Every replay starts with it. */
export function resetPointer(doc: Document): void {
  pointerOver.delete(doc);
}

function selfAndAncestors(element: Element): Element[] {
  const chain: Element[] = [];
  for (let node: Element | null = element; node; node = node.parentElement) chain.push(node);
  return chain;
}

/**
 * Moves the virtual pointer onto the element: out/leave on the element it was over, over/enter on
 * the new one (enter and leave only on ancestors not shared by both), then a move.
 */
export function movePointer(element: Element, keys: PointerEventInit = {}): void {
  const doc = element.ownerDocument;
  // No button changes while moving: pointer events say so with -1, mouse events with 0.
  const init = { ...keys, button: -1, buttons: 0 };
  const mouse = { ...keys, button: 0, buttons: 0 };
  const last = pointerOver.get(doc);
  if (last !== element) {
    const previous = last?.isConnected ? last : undefined;
    if (previous) {
      const leaving = selfAndAncestors(previous).filter((node) => !node.contains(element));
      const out = { ...init, relatedTarget: element };
      firePointer(previous, "pointerout", out);
      for (const node of leaving) firePointer(node, "pointerleave", out);
      firePointer(previous, "mouseout", { ...mouse, relatedTarget: element });
      for (const node of leaving)
        firePointer(node, "mouseleave", { ...mouse, relatedTarget: element });
    }
    const entering = selfAndAncestors(element)
      .filter((node) => !previous || !node.contains(previous))
      .reverse();
    const over = { ...init, relatedTarget: previous ?? null };
    firePointer(element, "pointerover", over);
    for (const node of entering) firePointer(node, "pointerenter", over);
    const mouseOver = { ...mouse, relatedTarget: previous ?? null };
    firePointer(element, "mouseover", mouseOver);
    for (const node of entering) firePointer(node, "mouseenter", mouseOver);
    pointerOver.set(doc, element);
  }
  firePointer(element, "pointermove", init);
  firePointer(element, "mousemove", mouse);
}

/** Focus without scrolling: scroll position is part of the snapshot and set by its own action. */
export function focusElement(element: Element): void {
  if (element instanceof HTMLElement || element instanceof SVGElement)
    element.focus({ preventScroll: true });
}

/**
 * What a real mousedown does to focus: the closest focusable element (the target included)
 * gets it; when there is none, the focused element loses it.
 */
export function focusFromPointer(element: Element): void {
  const doc = element.ownerDocument;
  for (const node of selfAndAncestors(element)) {
    focusElement(node);
    if (doc.activeElement === node) return;
  }
  if (doc.activeElement instanceof HTMLElement) doc.activeElement.blur();
}

const KEY_CODES: Record<string, number> = {
  Backspace: 8,
  Tab: 9,
  Enter: 13,
  Escape: 27,
  " ": 32,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  Delete: 46,
};

function codeFor(key: string): string {
  if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  if (key === " ") return "Space";
  return key.length > 1 ? key : "";
}

function keyCodeFor(key: string): number {
  return KEY_CODES[key] ?? (/^[a-z0-9]$/i.test(key) ? key.toUpperCase().charCodeAt(0) : 0);
}

/**
 * One key stroke: keydown, keypress (character keys and Enter, without ctrl/meta), the text
 * insertion with beforeinput/input when the element is editable, keyup. A cancelled keydown or
 * keypress suppresses what follows it, as in a browser.
 */
export function keyStroke(element: Element, key: string, modifiers?: readonly Modifier[]): void {
  const init: KeyboardEventInit = {
    key,
    code: codeFor(key),
    keyCode: keyCodeFor(key),
    bubbles: true,
    cancelable: true,
    composed: true,
    view: element.ownerDocument.defaultView,
    ...modifierFlags(modifiers),
  };
  const text = key === "Enter" ? "\n" : [...key].length === 1 ? key : null;
  if (
    element.dispatchEvent(new KeyboardEvent("keydown", init)) &&
    text !== null &&
    !init.ctrlKey &&
    !init.metaKey &&
    element.dispatchEvent(new KeyboardEvent("keypress", { ...init, ...charCodes(key, text) }))
  )
    insertText(element, text);
  element.dispatchEvent(new KeyboardEvent("keyup", init));
}

/** keypress carries the character in both `charCode` and `keyCode`, as browsers do. */
function charCodes(key: string, text: string) {
  const code = key === "Enter" ? 13 : (text.codePointAt(0) ?? 0);
  return { charCode: code, keyCode: code };
}

const TEXT_INPUT_TYPES = new Set(["email", "number", "password", "search", "tel", "text", "url"]);

export function isTextField(element: Element): element is HTMLInputElement | HTMLTextAreaElement {
  return (
    element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(element.type))
  );
}

export function isContentEditable(element: Element): element is HTMLElement {
  return element instanceof HTMLElement && element.isContentEditable;
}

/** True for disabled controls (fieldsets included) and read-only fields: users cannot edit them. */
export function isLocked(element: Element): boolean {
  return element.matches(":disabled") || ("readOnly" in element && element.readOnly === true);
}

/** Throws when the element is disabled or read-only, which a user could not change. */
export function assertEditable(element: Element, action: string): void {
  if (isLocked(element))
    throw new Error(`${action}: <${element.localName}> is disabled or read-only`);
}

/**
 * What was typed into a value-sanitizing input (number, email, url): the value a browser exposes
 * for "1." is "", so later characters are appended to the raw text instead.
 */
const rawText = new WeakMap<HTMLInputElement, { raw: string; value: string }>();

export function forgetRawText(element: Element): void {
  if (element instanceof HTMLInputElement) rawText.delete(element);
}

/** The text a field edits and the selection to replace within it. */
function editState(element: HTMLInputElement | HTMLTextAreaElement) {
  const pending = element instanceof HTMLInputElement ? rawText.get(element) : undefined;
  if (pending && pending.value === element.value && pending.raw !== element.value)
    return { text: pending.raw, start: pending.raw.length, end: pending.raw.length };
  const { value, selectionStart, selectionEnd } = element;
  return selectionStart === null || selectionEnd === null
    ? { text: value, start: value.length, end: value.length }
    : { text: value, start: selectionStart, end: selectionEnd };
}

function beforeInput(element: Element, inputType: string, data: string | null): boolean {
  return element.dispatchEvent(
    new InputEvent("beforeinput", {
      inputType,
      data,
      bubbles: true,
      cancelable: true,
      composed: true,
    }),
  );
}

/**
 * Inserts text at the caret of a text field, replacing the selection (beforeinput, value,
 * input), or of an editable element. Locked fields and a full `maxlength` (measured in UTF-16
 * code units, as browsers do) take nothing, and a cancelled beforeinput vetoes the insertion.
 */
export function insertText(element: Element, text: string): void {
  const inputType = text === "\n" ? "insertLineBreak" : "insertText";
  const data = text === "\n" ? null : text;
  if (isTextField(element)) {
    if (isLocked(element)) return;
    if (text === "\n" && !(element instanceof HTMLTextAreaElement)) return;
    const { text: current, start, end } = editState(element);
    const next = current.slice(0, start) + text + current.slice(end);
    if (element.maxLength >= 0 && next.length > element.maxLength) return;
    if (!beforeInput(element, inputType, data)) return;
    setNativeValue(element, next);
    if (element instanceof HTMLInputElement)
      rawText.set(element, { raw: next, value: element.value });
    if (element.value === next && element.selectionStart !== null)
      element.setSelectionRange(start + text.length, start + text.length);
    element.dispatchEvent(
      new InputEvent("input", { inputType, data, bubbles: true, composed: true }),
    );
  } else if (isContentEditable(element)) {
    // execCommand fires input but no beforeinput: dispatch it so the page can veto.
    if (
      !beforeInput(element, inputType === "insertLineBreak" ? "insertParagraph" : inputType, data)
    )
      return;
    element.ownerDocument.execCommand(
      text === "\n" ? "insertParagraph" : "insertText",
      false,
      text,
    );
  }
}

/**
 * Deletes the whole content as select-all + Backspace would: a cancellable beforeinput
 * (deleteContentBackward) first. Returns false when the page vetoed it.
 */
export function deleteAll(element: Element): boolean {
  if (isTextField(element)) {
    if (element.value === "") {
      // A number input showing "1." reports "": the raw text must go too.
      forgetRawText(element);
      return true;
    }
    if (!beforeInput(element, "deleteContentBackward", null)) return false;
    setNativeValue(element, "");
    forgetRawText(element);
    element.dispatchEvent(
      new InputEvent("input", {
        inputType: "deleteContentBackward",
        bubbles: true,
        composed: true,
      }),
    );
    return true;
  }
  if (isContentEditable(element)) {
    if (!element.hasChildNodes()) return true;
    if (!beforeInput(element, "deleteContentBackward", null)) return false;
    element.ownerDocument.getSelection()?.selectAllChildren(element);
    element.ownerDocument.execCommand("delete");
  }
  return true;
}

/** Assigns through the prototype, skipping the own property frameworks such as React install. */
function setOnPrototype(element: Element, property: string, value: unknown): boolean {
  const proto = Object.getPrototypeOf(element) as object;
  return property in proto && Reflect.set(proto, property, value, element);
}

/** Sets `value` through the prototype setter so React-controlled inputs notice the change. */
export function setNativeValue(element: Element, value: string): void {
  if (!setOnPrototype(element, "value", value))
    throw new Error(`<${element.localName}> has no value to set`);
}

/** Sets `checked` through the prototype setter, for the same reason as `setNativeValue`. */
export function setNativeChecked(element: HTMLInputElement, checked: boolean): void {
  setOnPrototype(element, "checked", checked);
}

export function fireInput(element: Element): void {
  element.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
}

export function fireChange(element: Element): void {
  element.dispatchEvent(new Event("change", { bubbles: true }));
}
