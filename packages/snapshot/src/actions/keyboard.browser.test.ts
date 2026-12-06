import { afterEach, describe, expect, it } from "vitest";
import { press } from "./press";
import { type } from "./type";

const mounted: Element[] = [];
afterEach(() => {
  for (const element of mounted.splice(0)) element.remove();
});

function mount(html: string): HTMLElement {
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.append(container);
  mounted.push(container);
  return container;
}

function get<T extends Element = HTMLInputElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`missing ${selector}`);
  return element;
}

const KEY_TYPES = ["keydown", "keypress", "beforeinput", "input", "keyup", "change"];

function record(target: HTMLInputElement | HTMLTextAreaElement): string[] {
  const log: string[] = [];
  for (const type of KEY_TYPES)
    target.addEventListener(type, (e) => {
      const detail = e instanceof KeyboardEvent ? e.key : e instanceof InputEvent ? e.data : null;
      log.push(`${type}:${detail ?? ""}:${target.value}`);
    });
  return log;
}

describe("type", () => {
  it("dispatches key and input events per character, then change", () => {
    mount('<input id="i">');
    const log = record(get("#i"));
    type(get("#i"), { text: "ab" });
    expect(log).toEqual([
      "keydown:a:",
      "keypress:a:",
      "beforeinput:a:",
      "input:a:a",
      "keyup:a:a",
      "keydown:b:a",
      "keypress:b:a",
      "beforeinput:b:a",
      "input:b:ab",
      "keyup:b:ab",
      "change::ab",
    ]);
    expect(document.activeElement).toBe(get("#i"));
  });

  it("clears the field first with replace", () => {
    mount('<input id="i" value="old">');
    const types: string[] = [];
    get("#i").addEventListener("input", (e) => {
      types.push(`${e.inputType}:${get("#i").value}`);
    });
    type(get("#i"), { text: "new", replace: true });
    expect(get("#i").value).toBe("new");
    expect(types[0]).toBe("deleteContentBackward:");
  });

  it("appends without replace", () => {
    mount('<input id="i" value="old">');
    type(get("#i"), { text: "er" });
    expect(get("#i").value).toBe("older");
  });

  it("inserts nothing when keydown is cancelled and fires no change", () => {
    mount('<input id="i">');
    get("#i").addEventListener("keydown", (e) => e.preventDefault());
    const log = record(get("#i"));
    type(get("#i"), { text: "a" });
    expect(get("#i").value).toBe("");
    expect(log).toEqual(["keydown:a:", "keyup:a:"]);
  });

  it("writes through the native setter so value trackers see a change", () => {
    mount('<input id="i">');
    const input = get("#i");
    // What React does: an own `value` property remembering the last value it set.
    let tracked = "";
    const native = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    Object.defineProperty(input, "value", {
      configurable: true,
      get: () => native?.get?.call(input) as string,
      set: (value: string) => {
        tracked = value;
        native?.set?.call(input, value);
      },
    });
    type(input, { text: "x" });
    expect(input.value).toBe("x");
    expect(tracked).toBe("");
  });

  it("turns newlines into Enter in a textarea and respects maxlength", () => {
    mount('<textarea id="t"></textarea><input id="i" maxlength="2">');
    type(get<HTMLTextAreaElement>("#t"), { text: "a\nb" });
    expect(get<HTMLTextAreaElement>("#t").value).toBe("a\nb");
    type(get("#i"), { text: "abc" });
    expect(get("#i").value).toBe("ab");
  });

  it("types at the end of a contenteditable", () => {
    mount('<div id="e" contenteditable="true">Hi</div>');
    const inputs: string[] = [];
    get<HTMLElement>("#e").addEventListener("input", (e) => inputs.push(e.data ?? ""));
    type(get<HTMLElement>("#e"), { text: " there" });
    expect(get<HTMLElement>("#e").textContent).toBe("Hi there");
    expect(inputs.join("")).toBe(" there");
    type(get<HTMLElement>("#e"), { text: "Yo", replace: true });
    expect(get<HTMLElement>("#e").textContent).toBe("Yo");
  });
});

describe("type at the caret", () => {
  it("replaces the selection of a focused field", () => {
    mount('<input id="i" value="abcd">');
    get("#i").focus();
    get("#i").setSelectionRange(1, 3);
    type(get("#i"), { text: "X" });
    expect(get("#i").value).toBe("aXd");
    expect(get("#i").selectionStart).toBe(2);
  });

  it("measures maxlength in UTF-16 code units and lets a selection be replaced", () => {
    mount('<input id="i" maxlength="4" value="abc">');
    type(get("#i"), { text: "😀" });
    expect(get("#i").value).toBe("abc");
    get("#i").setSelectionRange(1, 2);
    type(get("#i"), { text: "😀" });
    expect(get("#i").value).toBe("a😀c");
    get("#i").setSelectionRange(0, 4);
    type(get("#i"), { text: "wxyz" });
    expect(get("#i").value).toBe("wxyz");
  });

  it("types 1.5 into a number input through its invalid intermediate state", () => {
    mount('<input id="n" type="number">');
    const values: string[] = [];
    get("#n").addEventListener("input", () => values.push(get("#n").value));
    type(get("#n"), { text: "1.5" });
    expect(values).toEqual(["1", "", "1.5"]);
    expect(get("#n").valueAsNumber).toBe(1.5);
  });

  it("forgets the raw number text on replace", () => {
    mount('<input id="n" type="number">');
    type(get("#n"), { text: "1." });
    type(get("#n"), { text: "5", replace: true });
    expect(get("#n").value).toBe("5");
  });

  it("refuses read-only and disabled fields", () => {
    mount('<input id="r" readonly value="x"><input id="d" disabled>');
    expect(() => type(get("#r"), { text: "a" })).toThrow(/disabled or read-only/);
    expect(() => type(get("#d"), { text: "a" })).toThrow(/disabled or read-only/);
    expect(get("#r").value).toBe("x");
  });
});

describe("type vetoes", () => {
  it("keeps the content when the page vetoes the replace deletion", () => {
    mount('<input id="i" value="old">');
    get("#i").addEventListener("beforeinput", (e) => {
      if (e.inputType === "deleteContentBackward") e.preventDefault();
    });
    type(get("#i"), { text: "new", replace: true });
    expect(get("#i").value).toBe("oldnew");
  });

  it("replaces a contenteditable holding only an image", () => {
    mount('<div id="e" contenteditable="true"><img alt="x"></div>');
    type(get<HTMLElement>("#e"), { text: "Hi", replace: true });
    expect(get<HTMLElement>("#e").innerHTML).toBe("Hi");
  });

  it("honours a vetoed beforeinput in a contenteditable", () => {
    mount('<div id="e" contenteditable="true">Hi</div>');
    const editable = get<HTMLElement>("#e");
    const veto = (e: InputEvent) => e.preventDefault();
    editable.addEventListener("beforeinput", veto);
    type(editable, { text: "Yo", replace: true });
    expect(editable.textContent).toBe("Hi");
    editable.removeEventListener("beforeinput", veto);
    const before: string[] = [];
    editable.addEventListener("beforeinput", (e) => before.push(e.inputType));
    type(editable, { text: "!" });
    expect(before).toEqual(["insertText"]);
    expect(editable.textContent).toBe("Hi!");
  });
});

describe("press", () => {
  it("rejects a target that did not resolve", () => {
    expect(() => press(document, { key: "a" }, null)).toThrow(/target not found/);
  });

  it("gives printable keypress the character in keyCode and charCode", () => {
    mount('<input id="i">');
    const codes: string[] = [];
    for (const t of ["keydown", "keypress"])
      get("#i").addEventListener(t, (e) => {
        const k = e as KeyboardEvent;
        codes.push(`${t}:${k.keyCode}:${k.charCode}`);
      });
    press(document, { key: "a" }, get("#i"));
    expect(codes).toEqual(["keydown:65:0", "keypress:97:97"]);
  });

  it("sends keydown, keypress and keyup to the focused target", () => {
    mount('<input id="i">');
    const log: string[] = [];
    for (const t of ["keydown", "keypress", "keyup"])
      get("#i").addEventListener(t, (e) => {
        const k = e as KeyboardEvent;
        log.push(`${t}:${k.key}:${k.code}:${k.keyCode}`);
      });
    press(document, { key: "Enter" }, get("#i"));
    expect(document.activeElement).toBe(get("#i"));
    expect(log).toEqual([
      "keydown:Enter:Enter:13",
      "keypress:Enter:Enter:13",
      "keyup:Enter:Enter:13",
    ]);
    expect(get("#i").value).toBe("");
  });

  it("skips keypress for non-character keys and ctrl/meta shortcuts", () => {
    mount('<input id="i">');
    const log: string[] = [];
    for (const t of ["keydown", "keypress", "keyup"])
      document.addEventListener(t, (e) => log.push(`${t}:${(e as KeyboardEvent).ctrlKey}`), {
        once: true,
      });
    press(document, { key: "s", modifiers: ["ctrl"] }, get("#i"));
    expect(log).toEqual(["keydown:true", "keyup:true"]);
    expect(get("#i").value).toBe("");
  });

  it("goes to the focused element without a target", () => {
    mount('<input id="i">');
    get("#i").focus();
    const keys: string[] = [];
    get("#i").addEventListener("keydown", (e) => keys.push(e.key));
    press(document, { key: "Escape" });
    press(document, { key: "x" });
    expect(keys).toEqual(["Escape", "x"]);
    expect(get("#i").value).toBe("x");
  });
});
