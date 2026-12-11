/**
 * The snapshot recorder (05 · Recorder, M6-08): while a frame records, the user's interactions
 * become snapshot actions streamed to the host. Part of the snapshot engine bundle (`engine.ts`),
 * loaded only by frames that replay or record a snapshot.
 *
 * Listeners run in the capture phase, so the page cannot hide an interaction by stopping its
 * propagation, and only trusted events count: what the page dispatches itself is not an
 * interaction. (The browser marks the `change` that its own activation behavior fires as trusted,
 * so a page script calling `checkbox.click()` records a `check`; replaying it sets the same state.)
 * Conversions:
 * - typing into a field: one `type` with the field's whole text (`replace`), updated while the
 *   user keeps typing in that field (the host gets the same index again). Enter in a textarea or
 *   an editable element types a line break; a text key the page cancels (in `keydown` or in
 *   `beforeinput`, e.g. a chat box sending on Enter) becomes a `press`, so its handler runs again
 *   on replay without the text appearing;
 * - secret fields (`type=password`, or `autocomplete` `current-password`, `new-password`,
 *   `one-time-code`): their value is never recorded, nor the keys typed into them; only reaching
 *   the field (its focus or click) is. The timeline editor lets the user type a fake value;
 * - IME input: recorded once committed, as typing of the committed text. Replay types it key by
 *   key, so `composition*` listeners do not run (the replay engine cannot compose);
 * - checkbox and radio: `check`, never the click toggling them (nor the click of their label);
 * - `<select>`: `select` with the selected values, and range, color, date and time inputs:
 *   `setValue`, each committed change (`change` event) its own action. The updates of a range
 *   while it is dragged are not recorded, only where the gesture ends;
 * - clicks (left, right, double) on anything else, on the element clicked (its interactive
 *   ancestor only when the element itself cannot be targeted); a double click merges into the
 *   click before it on the same element;
 * - keys that do not type (Escape, Tab, arrows...), Enter outside a textarea, and keys with a
 *   modifier: `press`; a form submitted with Enter: `submit`;
 * - focus moves no other action replays: `focus` (e.g. a field clicked and left empty, or the
 *   element a Tab reached when nothing is done there, or only clicked with a `mousedown` the page
 *   cancels, which moves no focus), and `blur` when the focus goes nowhere without a click (a
 *   click replays its own focus change);
 * - scrolling: recorded once, as the final position of the viewport and of each scrolled element
 *   (an independently scrolling `<body>` included), when recording stops.
 * Not recorded: hover, drag and file uploads (they are added by editing the timeline).
 *
 * Limits: at most `MAX_RECORDED_ACTIONS` actions, `MAX_RECORDING_BYTES` (UTF-8) in all, and texts,
 * values and keys within `MAX_RECORDED_*`. The first interaction that does not fit truncates the
 * recording: nothing more is recorded and `onTruncated` is called.
 */
import { targetFor } from "@virta/snapshot";
import {
  MAX_RECORDED_ACTIONS,
  MAX_RECORDED_KEY_LENGTH,
  MAX_RECORDED_SELECTOR_LENGTH,
  MAX_RECORDED_TEXT_LENGTH,
  MAX_RECORDED_VALUES,
  MAX_RECORDING_BYTES,
  utf8Length,
} from "./messages";
import type { KnownAction, Modifier, Target } from "@virta/schema";

/** Receives each action at its index; an index already sent replaces that action. */
export type RecordSink = (index: number, action: KnownAction) => void;

export interface RecordingResult {
  count: number;
  truncated: boolean;
}

export interface Recorder {
  /** Stops listening, records what is pending and the final scroll positions. */
  stop(): RecordingResult;
}

const VALUE_INPUT_TYPES = new Set([
  "color",
  "date",
  "datetime-local",
  "month",
  "range",
  "time",
  "week",
]);
const TEXT_INPUT_TYPES = new Set(["email", "number", "password", "search", "tel", "text", "url"]);
const NON_TYPING_KEYS = new Set([
  "Enter",
  "Escape",
  "Tab",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  "Backspace",
  "Delete",
]);
/** Keys that only move the caret or edit text inside a field: typing records their effect. */
const FIELD_KEYS = new Set([
  "PageUp",
  "PageDown",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "Backspace",
  "Delete",
]);
const MODIFIER_KEYS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock", "Fn", "AltGraph"]);
const CLICK_TARGETS =
  "a[href],button,summary,label,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=checkbox],[role=switch],[role=radio],input[type=button],input[type=submit],input[type=reset],input[type=image]";

const isTextField = (element: Element): element is HTMLInputElement | HTMLTextAreaElement =>
  element instanceof HTMLTextAreaElement ||
  (element instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(element.type));
const isEditable = (element: Element): element is HTMLElement =>
  isTextField(element) || (element instanceof HTMLElement && element.isContentEditable);
const isMultiline = (element: Element): boolean =>
  element instanceof HTMLTextAreaElement ||
  (element instanceof HTMLElement && element.isContentEditable);
const isToggle = (element: Element): element is HTMLInputElement =>
  element instanceof HTMLInputElement && (element.type === "checkbox" || element.type === "radio");
const SECRET_AUTOCOMPLETE = new Set(["current-password", "new-password", "one-time-code"]);
/** A field whose value is a secret: never recorded. */
const isSecret = (element: Element): boolean =>
  (element instanceof HTMLInputElement && element.type === "password") ||
  ((element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) &&
    (element.getAttribute("autocomplete") ?? "")
      .toLowerCase()
      .split(/\s+/)
      .some((token) => SECRET_AUTOCOMPLETE.has(token)));
const isValueInput = (element: Element): element is HTMLInputElement =>
  element instanceof HTMLInputElement && VALUE_INPUT_TYPES.has(element.type);

function modifiersOf(event: KeyboardEvent | MouseEvent): Modifier[] | undefined {
  const modifiers: Modifier[] = [];
  if (event.shiftKey) modifiers.push("shift");
  if (event.altKey) modifiers.push("alt");
  if (event.ctrlKey) modifiers.push("ctrl");
  if (event.metaKey) modifiers.push("meta");
  return modifiers.length > 0 ? modifiers : undefined;
}

/** The element an event happened on, in the light DOM of the document (shadow hosts included). */
function elementOf(event: Event): Element | null {
  const target = event.target;
  return target instanceof Element ? target : null;
}

/** The editing host of a content-editable element (where typing is recorded). */
function editingHost(element: HTMLElement): HTMLElement {
  let host = element;
  while (host.parentElement?.isContentEditable) host = host.parentElement;
  return host;
}

/** The target of `element`, without a selector over the limit; null when nothing is left. */
function targetOf(element: Element | null): Target | null {
  if (!element) return null;
  const target = targetFor(element);
  const css = target?.fallback?.css;
  if (!target || css === undefined || css.length <= MAX_RECORDED_SELECTOR_LENGTH) return target;
  const fallback = { ...target.fallback, css: undefined };
  delete fallback.css;
  const kept = Object.keys(fallback).length > 0;
  if ("vid" in target) return kept ? { vid: target.vid, fallback } : { vid: target.vid };
  return fallback.role !== undefined || fallback.text !== undefined ? { fallback } : null;
}

/** Texts, values and keys within the limits of the protocol. */
function fits(action: KnownAction): boolean {
  switch (action.t) {
    case "type":
      return action.text.length <= MAX_RECORDED_TEXT_LENGTH;
    case "setValue":
      return action.value.length <= MAX_RECORDED_TEXT_LENGTH;
    case "select":
      return (
        action.values.length <= MAX_RECORDED_VALUES &&
        action.values.every((value) => value.length <= MAX_RECORDED_TEXT_LENGTH)
      );
    case "press":
      return action.key.length <= MAX_RECORDED_KEY_LENGTH;
    default:
      return true;
  }
}

/** A focus change waiting to see whether the next action replays it anyway. */
type PendingFocus = { kind: "focus" | "blur"; element: Element };

/** A text key in a field, recorded as a `press` only if the page cancelled it. */
type PendingKey = { event: KeyboardEvent; element: Element; input?: InputEvent };

/** How much one recording may hold (the protocol's limits unless a test lowers them). */
export interface RecordingLimits {
  actions: number;
  bytes: number;
}

const PROTOCOL_LIMITS: RecordingLimits = {
  actions: MAX_RECORDED_ACTIONS,
  bytes: MAX_RECORDING_BYTES,
};

/**
 * Starts recording the user's interactions in `win`; every action goes to `sink`, and
 * `onTruncated` is called once if an interaction does not fit the limits.
 */
export function createRecorder(
  win: Window,
  sink: RecordSink,
  onTruncated?: () => void,
  limits: RecordingLimits = PROTOCOL_LIMITS,
): Recorder {
  const doc = win.document;
  const actions: KnownAction[] = [];
  const sizes: number[] = [];
  let bytes = 0;
  let truncated = false;
  let stopped = false;
  /** The element the last action was recorded on, so typing and double clicks merge into it. */
  let lastElement: Element | null = null;
  let pendingFocus: PendingFocus | null = null;
  let pendingKey: PendingKey | null = null;
  let viewportScrolled = false;
  const scrolled = new Set<Element>();

  const truncate = (): void => {
    if (truncated) return;
    truncated = true;
    onTruncated?.();
  };

  /** Records `action`, or replaces the last one when `merge` and it is the same kind and element. */
  const push = (action: KnownAction, element: Element | null, merge = false): void => {
    if (truncated || stopped) return;
    const last = actions.length - 1;
    const index =
      merge && last >= 0 && actions[last]?.t === action.t && lastElement === element
        ? last
        : actions.length;
    const size = utf8Length(JSON.stringify(action));
    const total = bytes - (sizes[index] ?? 0) + size;
    if (index >= limits.actions || total > limits.bytes || !fits(action)) {
      truncate();
      return;
    }
    actions[index] = action;
    sizes[index] = size;
    bytes = total;
    lastElement = element;
    sink(index, action);
  };

  /** The `mousedown` of the click being recorded: cancelled, it moves no focus, then or on replay. */
  let mouseDown: MouseEvent | null = null;

  /** Whether replaying `action` on `element` gives `focused` the focus by itself. */
  const focusesOnReplay = (action: KnownAction, element: Element | null, focused: Element) => {
    switch (action.t) {
      case "click":
        // A click focuses the closest focusable element from where it lands, unless the page
        // cancels its mousedown.
        return element !== null && focused.contains(element) && !mouseDown?.defaultPrevented;
      case "check":
        return element !== null && focused.contains(element);
      case "type":
      case "select":
      case "setValue":
        return element === focused;
      case "press":
        return action.target !== undefined && element === focused;
      default:
        return false;
    }
  };

  const flushFocus = (): void => {
    const pending = pendingFocus;
    pendingFocus = null;
    if (!pending || !pending.element.isConnected) return;
    const target = targetOf(pending.element);
    if (target) push({ t: pending.kind, target }, pending.element);
  };

  /**
   * A text key the page cancelled (its keydown, or the beforeinput it caused) replays as a
   * `press`; one it let through, as typing.
   */
  const settleKey = (): void => {
    const pending = pendingKey;
    pendingKey = null;
    if (!pending || !(pending.event.defaultPrevented || pending.input?.defaultPrevented)) return;
    const { event, element } = pending;
    const target = targetOf(element);
    const modifiers = modifiersOf(event);
    emit(
      {
        t: "press",
        key: event.key,
        ...(modifiers ? { modifiers } : {}),
        ...(target ? { target } : {}),
      },
      element,
    );
  };

  /** Records an action, after the focus change before it unless the action replays it. */
  const emit = (action: KnownAction, element: Element | null, merge = false): void => {
    if (pendingFocus) {
      const replayed =
        pendingFocus.kind === "focus"
          ? focusesOnReplay(action, element, pendingFocus.element)
          : action.t === "click";
      if (replayed) pendingFocus = null;
      else flushFocus();
    }
    push(action, element, merge);
  };

  const onClick = (event: MouseEvent): void => {
    settleKey();
    const element = elementOf(event);
    if (!event.isTrusted || !element) return;
    // Toggles, selects, value inputs and fields record what they change, not the click.
    if (isToggle(element) || isValueInput(element) || isEditable(element)) return;
    if (element.closest("select, option")) return;
    // A label passes the click on to its control, which records its own change or typing.
    const control = element.closest("label")?.control;
    if (control && !(control instanceof HTMLButtonElement)) return;
    // The element clicked, so the page sees the same `event.target`; its interactive ancestor
    // only when it cannot be targeted itself.
    const ancestor = element.closest(CLICK_TARGETS);
    const own = targetOf(element);
    const clicked = own ? element : ancestor;
    const target = own ?? targetOf(ancestor);
    if (!target || !clicked) return;
    const modifiers = modifiersOf(event);
    const right = event.type === "contextmenu";
    const last = actions.at(-1);
    if (
      !right &&
      event.detail === 2 &&
      last?.t === "click" &&
      last.button === undefined &&
      lastElement === clicked &&
      (last.count ?? 1) === 1
    ) {
      emit({ ...last, count: 2 }, clicked, true);
      return;
    }
    emit(
      {
        t: "click",
        target,
        ...(right ? { button: "right" as const } : {}),
        ...(modifiers ? { modifiers } : {}),
      },
      clicked,
    );
  };

  /** The whole text of the field (or editing host) `element` is in, as one `type`. */
  const recordText = (element: Element): void => {
    const field = isTextField(element)
      ? element
      : element instanceof HTMLElement && element.isContentEditable
        ? editingHost(element)
        : null;
    if (!field) return;
    const target = targetOf(field);
    if (!target) return;
    const text = isTextField(field) ? field.value : field.innerText;
    emit({ t: "type", target, text, replace: true }, field, true);
  };

  const onInput = (event: Event): void => {
    const element = elementOf(event);
    if (!event.isTrusted || !element) return;
    // The key typed: not cancelled.
    if (pendingKey?.element === element || pendingKey?.element.contains(element)) pendingKey = null;
    settleKey();
    if (isSecret(element)) return;
    // Composed text is recorded once committed (`compositionend`).
    if ((event as InputEvent).isComposing) return;
    recordText(element);
  };

  const onCompositionEnd = (event: CompositionEvent): void => {
    const element = elementOf(event);
    if (!event.isTrusted || !element) return;
    pendingKey = null;
    if (!isSecret(element)) recordText(element);
  };

  const onBeforeInput = (event: InputEvent): void => {
    const element = elementOf(event);
    if (!event.isTrusted || !element || !pendingKey) return;
    // The text of the pending key: whether the page lets it in is known once dispatched.
    if (pendingKey.element === element || pendingKey.element.contains(element))
      pendingKey.input = event;
  };

  const onMouseDown = (event: MouseEvent): void => {
    if (event.isTrusted) mouseDown = event;
  };

  const onChange = (event: Event): void => {
    settleKey();
    const element = elementOf(event);
    if (!event.isTrusted || !element) return;
    const target = targetOf(element);
    if (!target) return;
    if (isToggle(element)) {
      emit({ t: "check", target, checked: element.checked }, element);
    } else if (element instanceof HTMLSelectElement) {
      const values = [...element.selectedOptions].map((option) => option.value);
      emit({ t: "select", target, values }, element);
    } else if (isValueInput(element)) {
      emit({ t: "setValue", target, value: element.value }, element);
    }
  };

  const press = (key: string, modifiers: Modifier[] | undefined, element: Element | null) => {
    const target =
      element && element !== doc.body && element !== doc.documentElement ? targetOf(element) : null;
    emit(
      { t: "press", key, ...(modifiers ? { modifiers } : {}), ...(target ? { target } : {}) },
      element,
    );
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    settleKey();
    const element = elementOf(event);
    if (!event.isTrusted || event.isComposing || MODIFIER_KEYS.has(event.key)) return;
    const modifiers = modifiersOf(event);
    const plain = !event.ctrlKey && !event.metaKey && !event.altKey;
    const character = event.key.length === 1 && plain;
    // Fields, value inputs and selects record what keys change in them, not the keys.
    const inField =
      element !== null &&
      (isEditable(element) || isValueInput(element) || element instanceof HTMLSelectElement);
    if (element && isSecret(element)) {
      // Nothing typed into a secret field is recorded; leaving it with Tab, Enter or Escape is.
      if (NON_TYPING_KEYS.has(event.key) && !FIELD_KEYS.has(event.key)) {
        press(event.key, modifiers, element);
      }
      return;
    }
    if (inField && element && isEditable(element)) {
      const text = character || (event.key === "Enter" && plain && isMultiline(element));
      if (text) {
        // Typed unless the page cancels it: known once the event is done.
        pendingKey = { event, element };
        win.setTimeout(settleKey, 0);
        return;
      }
    }
    if (inField && (character || FIELD_KEYS.has(event.key))) return;
    // Enter on a select commits its choice: the change records it.
    if (element instanceof HTMLSelectElement && event.key === "Enter") return;
    // Space and Enter on a button, link or toggle activate it: the click or change records it.
    if (
      element &&
      !inField &&
      (event.key === " " || event.key === "Enter") &&
      (element.matches(CLICK_TARGETS) || isToggle(element))
    )
      return;
    if (!inField && character && !modifiers) {
      // A character key outside a field: shortcuts the page may listen to.
      press(event.key, undefined, element);
      return;
    }
    if (!NON_TYPING_KEYS.has(event.key) && !modifiers) return;
    press(event.key, modifiers, element);
  };

  const onSubmit = (event: SubmitEvent): void => {
    settleKey();
    const form = elementOf(event);
    if (!event.isTrusted || !(form instanceof HTMLFormElement)) return;
    // A submit button's click replays the submission; Enter in a field does not, so it is added.
    const last = actions.at(-1);
    const target = targetOf(form);
    if (
      target &&
      last?.t === "press" &&
      last.key === "Enter" &&
      lastElement &&
      form.contains(lastElement)
    ) {
      emit({ t: "submit", target }, form);
    }
  };

  const onFocusIn = (event: FocusEvent): void => {
    const element = elementOf(event);
    if (!event.isTrusted || !element || element === doc.body || element === doc.documentElement)
      return;
    flushFocus();
    pendingFocus = { kind: "focus", element };
  };

  const onFocusOut = (event: FocusEvent): void => {
    const element = elementOf(event);
    if (!event.isTrusted || !element) return;
    // Focused and left without an action that replays the focus: the focus itself is recorded.
    flushFocus();
    if (event.relatedTarget === null) pendingFocus = { kind: "blur", element };
  };

  const onWindowBlur = (event: FocusEvent): void => {
    // The frame lost the focus to the editor: the page's element did not lose it to the page.
    if (event.target === win && pendingFocus?.kind === "blur") pendingFocus = null;
  };

  const onScroll = (event: Event): void => {
    if (!event.isTrusted) return;
    const target = event.target;
    if (target === doc || target === doc.scrollingElement) viewportScrolled = true;
    else if (target instanceof Element) scrolled.add(target);
  };

  const listeners: [string, (event: never) => void][] = [
    ["click", onClick],
    ["contextmenu", onClick],
    ["input", onInput],
    ["compositionend", onCompositionEnd],
    ["change", onChange],
    ["keydown", onKeyDown],
    ["beforeinput", onBeforeInput],
    ["mousedown", onMouseDown],
    ["submit", onSubmit],
    ["focusin", onFocusIn],
    ["focusout", onFocusOut],
    ["blur", onWindowBlur],
    ["scroll", onScroll],
  ];
  for (const [type, listener] of listeners) {
    win.addEventListener(type, listener as EventListener, {
      capture: true,
      passive: type === "scroll",
    });
  }

  return {
    stop() {
      for (const [type, listener] of listeners) {
        win.removeEventListener(type, listener as EventListener, { capture: true });
      }
      settleKey();
      flushFocus();
      if (viewportScrolled) {
        emit({ t: "scroll", x: Math.round(win.scrollX), y: Math.round(win.scrollY) }, null);
      }
      for (const element of scrolled) {
        const target = element.isConnected ? targetOf(element) : null;
        if (!target) continue;
        const x = Math.round(element.scrollLeft);
        const y = Math.round(element.scrollTop);
        emit({ t: "scroll", target, x, y }, element);
      }
      scrolled.clear();
      stopped = true;
      return { count: actions.length, truncated };
    },
  };
}
