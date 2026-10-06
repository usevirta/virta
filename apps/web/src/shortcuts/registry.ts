/**
 * Keyboard shortcut registry, the single source of every binding of the editor. One window
 * listener dispatches the registered combos; each registration carries the metadata the help
 * modal lists (id, group, label key), so what is bound and what is documented cannot drift.
 *
 * Combo syntax: modifiers `mod` (Cmd on Mac, Ctrl elsewhere), `shift`, `alt`, then the key, joined
 * with `+` (`mod+\\`, `shift+e`, `alt+l`, `?`).
 *
 * Scopes: a `canvas` shortcut stays out of text fields, the code editor and frames in interaction
 * mode (the frame owns the keys then); a `global` shortcut fires everywhere, and `allowInInput`
 * lets a canvas shortcut fire inside text fields too.
 */

export type ShortcutGroup = "tools" | "view" | "edit" | "arrange" | "panels" | "help";
export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = [
  "tools",
  "view",
  "edit",
  "arrange",
  "panels",
  "help",
];
export type ShortcutScope = "canvas" | "global";

export type Shortcut = {
  /** Stable id; several combos may share one id (Delete and Backspace) and list as one row. */
  id: string;
  combo: string;
  group: ShortcutGroup;
  /** Key under `shortcuts.actions` in the common catalog. */
  labelKey: string;
  scope?: ShortcutScope;
  /** Fire also while focus is in a text field or code editor. */
  allowInInput?: boolean;
  /** Sort position inside the group in the help modal (default 100). */
  order?: number;
  /** When it returns false the shortcut is skipped and the key goes on to the next binding. */
  when?: () => boolean;
  run: (event: KeyboardEvent) => void;
};

/** What the help modal lists: one row per id with all its combos. */
export type ShortcutInfo = {
  id: string;
  group: ShortcutGroup;
  labelKey: string;
  combos: readonly string[];
};

type Parsed = { key: string; mod: boolean; shift: boolean; alt: boolean };

export const IS_MAC =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform);

export function parseCombo(combo: string): Parsed {
  const parts = combo.toLowerCase().split("+");
  // "mod++" ends with an empty part: the key is "+" itself.
  const key = parts.at(-1) === "" ? "+" : (parts.pop() ?? "");
  return {
    key,
    mod: parts.includes("mod"),
    shift: parts.includes("shift"),
    alt: parts.includes("alt"),
  };
}

const CODES: Record<string, string> = {
  "\\": "Backslash",
  "/": "Slash",
  "=": "Equal",
  "-": "Minus",
  ",": "Comma",
  ".": "Period",
};

/** Physical key for the combo key, so layouts where the character needs a modifier still match. */
function codeOf(key: string): string | undefined {
  if (/^[a-z]$/.test(key)) return `Key${key.toUpperCase()}`;
  if (/^[0-9]$/.test(key)) return `Digit${key}`;
  return CODES[key];
}

export type KeyLike = Pick<
  KeyboardEvent,
  "key" | "code" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey"
>;

export function matchesCombo(event: KeyLike, combo: string, isMac = IS_MAC): boolean {
  const parsed = parseCombo(combo);
  const mod = isMac ? event.metaKey : event.ctrlKey;
  const other = isMac ? event.ctrlKey : event.metaKey;
  if (mod !== parsed.mod || other || event.altKey !== parsed.alt) return false;
  const key = event.key.toLowerCase();
  if (key === parsed.key || (codeOf(parsed.key) ?? "") === event.code) {
    // Shifted characters (?, +) carry shift implicitly; letters and named keys must match it.
    const shiftMatters = /^[a-z0-9]$/.test(parsed.key) || parsed.key.length > 1;
    return !shiftMatters || event.shiftKey === parsed.shift;
  }
  return false;
}

type NameKey =
  | "shift"
  | "alt"
  | "mod"
  | "escape"
  | "enter"
  | "space"
  | "delete"
  | "backspace"
  | "arrowup"
  | "arrowdown"
  | "arrowleft"
  | "arrowright";
export type KeyNames = Partial<Record<NameKey, string>>;

const SYMBOLS_MAC: Record<string, string> = {
  mod: "⌘",
  shift: "⇧",
  alt: "⌥",
  enter: "↵",
  delete: "⌦",
  backspace: "⌫",
};
const KEY_SYMBOLS: Record<string, string> = {
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  escape: "Esc",
  enter: "Enter",
  space: "Space",
  delete: "Del",
  backspace: "⌫",
  "=": "+",
  "-": "−",
};

/**
 * Platform label for a combo: ⌘\\ on Mac, Ctrl+\\ elsewhere. `names` replaces the words of the
 * non-Mac label (Shift, Esc, Enter) with their translation; Mac symbols are universal.
 */
export function formatShortcut(combo: string, isMac = IS_MAC, names: KeyNames = {}): string {
  const parsed = parseCombo(combo);
  const label = (name: NameKey, fallback: string) =>
    isMac ? (SYMBOLS_MAC[name] ?? fallback) : (names[name] ?? fallback);
  const parts: string[] = [];
  if (parsed.mod) parts.push(label("mod", "Ctrl"));
  if (parsed.alt) parts.push(label("alt", "Alt"));
  if (parsed.shift) parts.push(label("shift", "Shift"));
  const key = parsed.key;
  if (key.length === 1 && !(key in KEY_SYMBOLS)) parts.push(key.toUpperCase());
  else parts.push(label(key as NameKey, KEY_SYMBOLS[key] ?? key));
  return isMac ? parts.join("") : parts.join("+");
}

/** Text fields, contenteditable areas and the code editor keep their own keys. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target.closest(".monaco-editor")) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) {
    return !["button", "checkbox", "radio", "range", "color", "submit", "reset"].includes(
      target.type,
    );
  }
  return false;
}

const registry = new Set<Shortcut>();
const listeners = new Set<() => void>();
let infoCache: readonly ShortcutInfo[] = [];
let frameInteraction = false;

function rebuild(): void {
  const rows = new Map<string, { info: ShortcutInfo; order: number }>();
  for (const shortcut of registry) {
    const row = rows.get(shortcut.id);
    if (row) {
      if (!row.info.combos.includes(shortcut.combo)) {
        row.info = { ...row.info, combos: [...row.info.combos, shortcut.combo] };
      }
    } else {
      rows.set(shortcut.id, {
        info: {
          id: shortcut.id,
          group: shortcut.group,
          labelKey: shortcut.labelKey,
          combos: [shortcut.combo],
        },
        order: shortcut.order ?? 100,
      });
    }
  }
  infoCache = [...rows.values()]
    .sort(
      (a, b) =>
        SHORTCUT_GROUPS.indexOf(a.info.group) - SHORTCUT_GROUPS.indexOf(b.info.group) ||
        a.order - b.order,
    )
    .map((row) => row.info);
  for (const listener of [...listeners]) listener();
}

/** Every registered shortcut, one row per id, grouped in display order. The array is stable. */
export function listShortcuts(): readonly ShortcutInfo[] {
  return infoCache;
}

export function subscribeShortcuts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * A frame in interaction mode captures the keys: while on, only `global` shortcuts fire. The
 * frame interaction code (M1-26) sets it on entering and leaving the mode.
 */
export function setFrameInteraction(active: boolean): void {
  frameInteraction = active;
}

/** Dispatch of one key event; exported for tests, the window listener calls it. */
export function dispatchShortcut(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing) return false;
  const inInput = isEditableTarget(event.composedPath()[0] ?? event.target);
  // Latest registration wins, so a feature can override a shortcut while it is mounted.
  for (const shortcut of [...registry].reverse()) {
    if (inInput && !shortcut.allowInInput && shortcut.scope !== "global") continue;
    if (frameInteraction && shortcut.scope !== "global") continue;
    if (!matchesCombo(event, shortcut.combo)) continue;
    if (shortcut.when && !shortcut.when()) continue;
    event.preventDefault();
    shortcut.run(event);
    return true;
  }
  return false;
}

function onKeyDown(event: KeyboardEvent): void {
  dispatchShortcut(event);
}

/** Adds a shortcut; returns the function that removes it. */
export function registerShortcut(shortcut: Shortcut): () => void {
  const entry = { ...shortcut };
  if (registry.size === 0) window.addEventListener("keydown", onKeyDown);
  registry.add(entry);
  rebuild();
  return () => {
    registry.delete(entry);
    if (registry.size === 0) window.removeEventListener("keydown", onKeyDown);
    rebuild();
  };
}
