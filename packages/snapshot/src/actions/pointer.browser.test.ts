import { afterEach, describe, expect, it } from "vitest";
import { resetPointer } from "../events";
import { click } from "./click";
import { blur, focus } from "./focus";
import { hover } from "./hover";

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

function get<T extends Element = HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`missing ${selector}`);
  return element;
}

function record(target: EventTarget, types: string[], label = ""): string[] {
  const log: string[] = [];
  for (const type of types) target.addEventListener(type, () => log.push(label + type));
  return log;
}

const POINTER_TYPES = [
  "pointerover",
  "pointerenter",
  "mouseover",
  "mouseenter",
  "pointermove",
  "mousemove",
  "pointerdown",
  "mousedown",
  "focus",
  "pointerup",
  "mouseup",
  "click",
  "dblclick",
  "contextmenu",
  "auxclick",
  "pointerout",
  "pointerleave",
  "mouseout",
  "mouseleave",
];

describe("click", () => {
  it("dispatches the exact sequence a mouse user produces", () => {
    mount('<button id="b">Go</button>');
    const log = record(get("#b"), POINTER_TYPES);
    click(get("#b"));
    expect(log).toEqual([
      "pointerover",
      "pointerenter",
      "mouseover",
      "mouseenter",
      "pointermove",
      "mousemove",
      "pointerdown",
      "mousedown",
      "focus",
      "pointerup",
      "mouseup",
      "click",
    ]);
  });

  it("sets button, coordinates, detail and pointer type on the click", () => {
    mount(
      '<button id="b" style="position:fixed;left:10px;top:20px;width:100px;height:40px">Go</button>',
    );
    let event: MouseEvent | undefined;
    get("#b").addEventListener("click", (e) => (event = e));
    click(get("#b"));
    expect(event).toBeInstanceOf(PointerEvent);
    expect(event).toMatchObject({
      button: 0,
      detail: 1,
      clientX: 60,
      clientY: 40,
      pointerType: "mouse",
    });
  });

  it("repeats the press for a double click with modifiers and ends with dblclick", () => {
    mount('<button id="b">Go</button>');
    const button = get("#b");
    const log: string[] = [];
    for (const type of ["mousedown", "click", "dblclick"])
      button.addEventListener(type, (e) => {
        const m = e as MouseEvent;
        log.push(`${type}:${m.detail}:${m.shiftKey}:${m.metaKey}`);
      });
    click(button, { count: 2, modifiers: ["shift"] });
    expect(log).toEqual([
      "mousedown:1:true:false",
      "click:1:true:false",
      "mousedown:2:true:false",
      "click:2:true:false",
      "dblclick:2:true:false",
    ]);
  });

  it("opens the context menu with the right button instead of clicking", () => {
    mount('<div id="d">menu</div>');
    const log = record(get("#d"), POINTER_TYPES.slice(6));
    let button = -1;
    get("#d").addEventListener("contextmenu", (e) => (button = e.button));
    click(get("#d"), { button: "right" });
    expect(log).toEqual([
      "pointerdown",
      "mousedown",
      "contextmenu",
      "pointerup",
      "mouseup",
      "auxclick",
    ]);
    expect(button).toBe(2);
  });

  it("focuses the closest focusable element and blurs when there is none", () => {
    mount('<input id="i"><button id="b"><span id="s">Go</span></button><p id="p">text</p>');
    click(get("#s"));
    expect(document.activeElement).toBe(get("#b"));
    get("#i").focus();
    click(get("#p"));
    expect(document.activeElement).toBe(document.body);
  });

  it("keeps focus where it is when mousedown is cancelled", () => {
    mount('<input id="i"><button id="b">Go</button>');
    get("#b").addEventListener("mousedown", (e) => e.preventDefault());
    get("#i").focus();
    click(get("#b"));
    expect(document.activeElement).toBe(get("#i"));
  });

  it("skips mouse events and focus when pointerdown is cancelled but still clicks", () => {
    mount('<input id="i"><button id="b">Go</button>');
    get("#b").addEventListener("pointerdown", (e) => e.preventDefault());
    get("#i").focus();
    const log = record(get("#b"), POINTER_TYPES.slice(6));
    click(get("#b"));
    expect(log).toEqual(["pointerdown", "pointerup", "click"]);
    expect(document.activeElement).toBe(get("#i"));
  });

  it("reports button and buttons as a browser does", () => {
    mount('<button id="b">Go</button>');
    const seen: string[] = [];
    for (const type of POINTER_TYPES.slice(0, 12))
      get("#b").addEventListener(type, (e) => {
        if (e instanceof MouseEvent) seen.push(`${type}:${e.button}:${e.buttons}`);
      });
    click(get("#b"));
    expect(seen).toEqual([
      "pointerover:-1:0",
      "pointerenter:-1:0",
      "mouseover:0:0",
      "mouseenter:0:0",
      "pointermove:-1:0",
      "mousemove:0:0",
      "pointerdown:0:1",
      "mousedown:0:1",
      "pointerup:0:0",
      "mouseup:0:0",
      "click:0:0",
    ]);
  });

  it("runs the default activation of the target", () => {
    mount('<input id="c" type="checkbox">');
    click(get("#c"));
    expect(get<HTMLInputElement>("#c").checked).toBe(true);
  });
});

describe("hover", () => {
  it("enters only the ancestors the pointer was not already in", () => {
    mount('<div id="card"><span id="a">A</span><span id="b">B</span></div>');
    hover(get("#a"));
    const card = record(get("#card"), ["mouseenter", "mouseleave"], "card:");
    const a = record(get("#a"), ["pointerout", "pointerleave", "mouseout", "mouseleave"], "a:");
    const b = record(get("#b"), POINTER_TYPES, "b:");
    hover(get("#b"));
    expect(card).toEqual([]);
    expect(a).toEqual(["a:pointerout", "a:pointerleave", "a:mouseout", "a:mouseleave"]);
    expect(b).toEqual([
      "b:pointerover",
      "b:pointerenter",
      "b:mouseover",
      "b:mouseenter",
      "b:pointermove",
      "b:mousemove",
    ]);
  });

  it("only moves when the pointer is already over the element", () => {
    mount('<span id="a">A</span>');
    hover(get("#a"));
    const log = record(get("#a"), POINTER_TYPES);
    hover(get("#a"));
    expect(log).toEqual(["pointermove", "mousemove"]);
  });
});

describe("resetPointer", () => {
  it("starts a replay with no pointer history in the document", () => {
    mount('<span id="a">A</span>');
    hover(get("#a"));
    resetPointer(document);
    const log = record(get("#a"), POINTER_TYPES);
    hover(get("#a"));
    expect(log).toEqual([
      "pointerover",
      "pointerenter",
      "mouseover",
      "mouseenter",
      "pointermove",
      "mousemove",
    ]);
  });
});

describe("focus and blur", () => {
  it("moves focus with the matching events", () => {
    mount('<input id="i">');
    const log = record(get("#i"), ["focus", "focusin", "blur", "focusout"]);
    focus(get("#i"));
    expect(document.activeElement).toBe(get("#i"));
    blur(get("#i"));
    expect(document.activeElement).toBe(document.body);
    expect(log).toEqual(["focus", "focusin", "blur", "focusout"]);
  });
});
