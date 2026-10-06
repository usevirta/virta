import { describe, expect, it } from "vitest";
import { formatShortcut, matchesCombo, parseCombo, type KeyLike } from "./registry";

function key(init: Partial<KeyLike> & { key: string }): KeyLike {
  return { code: "", metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...init };
}

describe("shortcuts", () => {
  it("parses modifiers and the key, including the plus key", () => {
    expect(parseCombo("mod+\\")).toEqual({ key: "\\", mod: true, shift: false, alt: false });
    expect(parseCombo("mod++")).toEqual({ key: "+", mod: true, shift: false, alt: false });
    expect(parseCombo("Shift+E")).toEqual({ key: "e", mod: false, shift: true, alt: false });
  });

  it.each([
    ["mod+\\", key({ key: "\\", metaKey: true }), true, true],
    ["mod+\\", key({ key: "\\", ctrlKey: true }), false, true],
    ["mod+\\", key({ key: "\\", ctrlKey: true }), true, false],
    ["mod+\\", key({ key: "\\" }), true, false],
    // Layouts where backslash needs another modifier still report the physical key.
    ["mod+\\", key({ key: "ù", code: "Backslash", metaKey: true }), true, true],
    ["alt+l", key({ key: "¬", code: "KeyL", altKey: true }), true, true],
    ["shift+e", key({ key: "E", shiftKey: true }), true, true],
    ["shift+e", key({ key: "e" }), true, false],
    ["e", key({ key: "E", shiftKey: true }), true, false],
    ["?", key({ key: "?", shiftKey: true }), true, true],
  ])("%s matches %o on mac=%s: %s", (combo, event, isMac, expected) => {
    expect(matchesCombo(event, combo, isMac)).toBe(expected);
  });

  it("formats combos with platform symbols", () => {
    expect(formatShortcut("mod+\\", true)).toBe("⌘\\");
    expect(formatShortcut("mod+\\", false)).toBe("Ctrl+\\");
    expect(formatShortcut("alt+l", true)).toBe("⌥L");
    expect(formatShortcut("mod+shift+k", false)).toBe("Ctrl+Shift+K");
  });

  it("labels named keys, with translated words off Mac", () => {
    expect(formatShortcut("shift+arrowleft", true)).toBe("⇧←");
    expect(formatShortcut("backspace", true)).toBe("⌫");
    expect(formatShortcut("escape", false)).toBe("Esc");
    expect(formatShortcut("mod+shift+g", false, { shift: "Maiusc", mod: "Ctrl" })).toBe(
      "Ctrl+Maiusc+G",
    );
    expect(formatShortcut("enter", false, { enter: "Invio" })).toBe("Invio");
    expect(formatShortcut("mod+=", true)).toBe("⌘+");
  });
});
