/**
 * Keyboard shortcut registry. One window listener dispatches every registered combo; the shell
 * registers the global ones (Mod+\) and the editor features add theirs through the same seam.
 *
 * Combo syntax: modifiers `mod` (Cmd on Mac, Ctrl elsewhere), `shift`, `alt`, then the key, joined
 * with `+` (`mod+\\`, `shift+e`, `alt+l`, `?`).
 */

export type Shortcut = {
  combo: string;
  run: (event: KeyboardEvent) => void;
  /** Fire also while focus is in a text field or code editor (only global shortcuts do). */
  allowInInput?: boolean;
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

const SYMBOLS_MAC: Record<string, string> = { mod: "⌘", shift: "⇧", alt: "⌥" };
const SYMBOLS_OTHER: Record<string, string> = { mod: "Ctrl", shift: "Shift", alt: "Alt" };

/** Platform label for a combo: ⌘\ on Mac, Ctrl+\ elsewhere. */
export function formatShortcut(combo: string, isMac = IS_MAC): string {
  const parsed = parseCombo(combo);
  const symbols = isMac ? SYMBOLS_MAC : SYMBOLS_OTHER;
  const parts: string[] = [];
  if (parsed.mod) parts.push(symbols["mod"] ?? "");
  if (parsed.alt) parts.push(symbols["alt"] ?? "");
  if (parsed.shift) parts.push(symbols["shift"] ?? "");
  parts.push(parsed.key.length === 1 ? parsed.key.toUpperCase() : parsed.key);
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

function onKeyDown(event: KeyboardEvent): void {
  if (event.defaultPrevented || event.isComposing) return;
  const inInput = isEditableTarget(event.composedPath()[0] ?? event.target);
  // Latest registration wins, so a feature can override a shortcut while it is mounted.
  for (const shortcut of [...registry].reverse()) {
    if (inInput && !shortcut.allowInInput) continue;
    if (!matchesCombo(event, shortcut.combo)) continue;
    event.preventDefault();
    shortcut.run(event);
    return;
  }
}

/** Adds a shortcut; returns the function that removes it. */
export function registerShortcut(shortcut: Shortcut): () => void {
  if (registry.size === 0) window.addEventListener("keydown", onKeyDown);
  registry.add(shortcut);
  return () => {
    registry.delete(shortcut);
    if (registry.size === 0) window.removeEventListener("keydown", onKeyDown);
  };
}
