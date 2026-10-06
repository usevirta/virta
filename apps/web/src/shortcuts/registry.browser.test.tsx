import { afterEach, describe, expect, it, vi } from "vitest";
import {
  dispatchShortcut,
  listShortcuts,
  registerShortcut,
  setFrameInteraction,
  type Shortcut,
} from "./registry";

function spec(patch: Partial<Shortcut> & Pick<Shortcut, "combo" | "run">): Shortcut {
  return { id: patch.combo, group: "tools", labelKey: "tool.select", ...patch };
}

function press(key: string, target: EventTarget = document.body, init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    key,
    code: `Key${key.toUpperCase()}`,
    bubbles: true,
    cancelable: true,
    composed: true,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}

const removers: (() => void)[] = [];
function bind(shortcut: Shortcut) {
  removers.push(registerShortcut(shortcut));
}

afterEach(() => {
  for (const remove of removers.splice(0)) remove();
  setFrameInteraction(false);
  document.body.replaceChildren();
});

describe("shortcut scopes", () => {
  it("fires on the canvas", () => {
    const run = vi.fn();
    bind(spec({ combo: "v", run }));
    press("v");
    expect(run).toHaveBeenCalledOnce();
  });

  it("does not fire while focus is in a text input, textarea or contenteditable", () => {
    const run = vi.fn();
    bind(spec({ combo: "v", run }));
    const input = document.createElement("input");
    const area = document.createElement("textarea");
    const editable = document.createElement("div");
    editable.contentEditable = "true";
    document.body.append(input, area, editable);
    for (const target of [input, area, editable]) {
      target.focus();
      const event = press("v", target);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(run).not.toHaveBeenCalled();
  });

  it("does not fire while focus is inside the Monaco editor", () => {
    const run = vi.fn();
    bind(spec({ combo: "v", run }));
    const editor = document.createElement("div");
    editor.className = "monaco-editor";
    const inner = document.createElement("div");
    editor.append(inner);
    document.body.append(editor);
    press("v", inner);
    expect(run).not.toHaveBeenCalled();
  });

  it("fires in a text field only for allowInInput and global shortcuts", () => {
    const allowed = vi.fn();
    const global = vi.fn();
    const plain = vi.fn();
    bind(spec({ combo: "a", allowInInput: true, run: allowed }));
    bind(spec({ combo: "b", scope: "global", run: global }));
    bind(spec({ combo: "c", run: plain }));
    const input = document.createElement("input");
    document.body.append(input);
    input.focus();
    for (const key of ["a", "b", "c"]) press(key, input);
    expect(allowed).toHaveBeenCalledOnce();
    expect(global).toHaveBeenCalledOnce();
    expect(plain).not.toHaveBeenCalled();
  });

  it("suppresses canvas shortcuts while a frame is in interaction mode, keeping global ones", () => {
    const canvas = vi.fn();
    const global = vi.fn();
    bind(spec({ combo: "v", run: canvas }));
    bind(spec({ combo: "b", scope: "global", run: global }));
    setFrameInteraction(true);
    press("v");
    press("b");
    expect(canvas).not.toHaveBeenCalled();
    expect(global).toHaveBeenCalledOnce();
    setFrameInteraction(false);
    press("v");
    expect(canvas).toHaveBeenCalledOnce();
  });

  it("skips a shortcut whose `when` is false and lets the next binding run", () => {
    const first = vi.fn();
    const second = vi.fn();
    bind(spec({ combo: "v", run: first }));
    bind(spec({ combo: "v", when: () => false, run: second }));
    const event = press("v");
    expect(second).not.toHaveBeenCalled();
    expect(first).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(true);
  });

  it("leaves a key alone, without preventing it, when no binding applies", () => {
    bind(spec({ combo: "v", when: () => false, run: vi.fn() }));
    expect(press("v").defaultPrevented).toBe(false);
  });

  it("ignores events another handler already handled", () => {
    const run = vi.fn();
    bind(spec({ combo: "v", run }));
    const event = new KeyboardEvent("keydown", { key: "v", code: "KeyV", cancelable: true });
    event.preventDefault();
    expect(dispatchShortcut(event)).toBe(false);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("shortcut listing", () => {
  it("lists one row per id with every combo, in group order, and drops removed ones", () => {
    bind(
      spec({
        id: "edit.delete",
        combo: "delete",
        group: "edit",
        labelKey: "edit.delete",
        run: vi.fn(),
      }),
    );
    bind(
      spec({
        id: "edit.delete",
        combo: "backspace",
        group: "edit",
        labelKey: "edit.delete",
        run: vi.fn(),
      }),
    );
    bind(
      spec({
        id: "tool.select",
        combo: "v",
        group: "tools",
        labelKey: "tool.select",
        run: vi.fn(),
      }),
    );
    const rows = listShortcuts();
    expect(rows.map((row) => row.id)).toEqual(["tool.select", "edit.delete"]);
    expect(rows[1]?.combos).toEqual(["delete", "backspace"]);
    removers.splice(0).forEach((remove) => {
      remove();
    });
    expect(listShortcuts()).toEqual([]);
  });
});
