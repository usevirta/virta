import { afterEach, describe, expect, it } from "vitest";
import { drag } from "./drag";
import { scroll } from "./scroll";

const mounted: Element[] = [];
afterEach(() => {
  for (const element of mounted.splice(0)) element.remove();
  window.scrollTo({ left: 0, top: 0, behavior: "instant" });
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

describe("scroll", () => {
  it("scrolls the window to a position, to the bottom and back to the top", () => {
    mount('<div style="height:5000px;width:5000px"></div>');
    scroll(document, { x: 30, y: 400 });
    expect([window.scrollX, window.scrollY]).toEqual([30, 400]);
    scroll(document, { to: "bottom" });
    expect(window.scrollY).toBe(document.documentElement.scrollHeight - window.innerHeight);
    expect(window.scrollX).toBe(30);
    scroll(document, { to: "top" });
    expect(window.scrollY).toBe(0);
  });

  it("ignores smooth scrolling", () => {
    mount('<div style="height:5000px"></div>');
    document.documentElement.style.scrollBehavior = "smooth";
    try {
      scroll(document, { y: 300 });
      expect(window.scrollY).toBe(300);
    } finally {
      document.documentElement.style.scrollBehavior = "";
    }
  });

  it("scrolls the content of a target element", () => {
    mount(
      '<div id="box" style="height:100px;overflow:auto"><div style="height:1000px"></div></div>',
    );
    scroll(document, { y: 250 }, get("#box"));
    expect(get("#box").scrollTop).toBe(250);
    scroll(document, { to: "bottom" }, get("#box"));
    expect(get("#box").scrollTop).toBe(900);
    expect(window.scrollY).toBe(0);
  });

  it("brings a target into view", () => {
    mount('<div style="height:3000px"></div><p id="far">Far</p><div style="height:3000px"></div>');
    scroll(document, { to: "element" }, get("#far"));
    expect(Math.round(get("#far").getBoundingClientRect().top)).toBe(0);
  });

  it("refuses a missing target and to: element without one", () => {
    expect(() => scroll(document, { y: 10 }, null)).toThrow(/not found/);
    expect(() => scroll(document, { to: "element" })).toThrow(/needs a target/);
  });
});

describe("drag", () => {
  it("drags a handle that captures the pointer: pointer events follow the capture", () => {
    mount('<div id="h" style="position:fixed;left:10px;top:10px;width:20px;height:20px"></div>');
    const handle = get("#h");
    const nativeCapture = Object.getOwnPropertyDescriptor(Element.prototype, "setPointerCapture");
    const log = record(handle, [
      "pointerdown",
      "mousedown",
      "gotpointercapture",
      "pointerup",
      "mouseup",
      "lostpointercapture",
      "click",
    ]);
    let start: { x: number; y: number } | null = null;
    handle.addEventListener("pointerdown", (event) => {
      handle.setPointerCapture(event.pointerId);
      start = { x: event.clientX, y: event.clientY };
    });
    handle.addEventListener("pointermove", (event) => {
      if (!start || !handle.hasPointerCapture(event.pointerId)) return;
      handle.style.transform = `translate(${event.clientX - start.x}px, ${event.clientY - start.y}px)`;
    });
    drag(handle, { dx: 100, dy: 40 });
    expect(handle.style.transform).toBe("translate(100px, 40px)");
    expect(log).toEqual([
      "pointerdown",
      "mousedown",
      "gotpointercapture",
      "pointerup",
      "mouseup",
      "lostpointercapture",
    ]);
    expect(Object.getOwnPropertyDescriptor(Element.prototype, "setPointerCapture")).toEqual(
      nativeCapture,
    );
  });

  it("honours pointer ids: another pointer neither captures nor releases the dragged one", () => {
    mount(
      '<div id="h" style="position:fixed;left:0;top:0;width:20px;height:20px"></div>' +
        '<div id="far" style="position:fixed;left:150px;top:0;width:50px;height:50px"></div>',
    );
    const handle = get("#h");
    const errors: string[] = [];
    const attempt = (call: () => void) => {
      try {
        call();
      } catch (error) {
        errors.push((error as DOMException).name);
      }
    };
    handle.addEventListener("pointerdown", (event) => {
      handle.setPointerCapture(event.pointerId);
      attempt(() => handle.setPointerCapture(7));
    });
    handle.addEventListener("pointermove", () => attempt(() => handle.releasePointerCapture(2)));
    const log = record(handle, ["pointerup", "mouseup"]);
    drag(handle, get("#far"));
    expect(errors[0]).toBe("NotFoundError");
    expect(errors.every((name) => name === "NotFoundError")).toBe(true);
    expect(log).toEqual(["pointerup", "mouseup"]);
    expect(handle.hasPointerCapture(1)).toBe(false);
  });

  it("sends pointer and mouse events to the element under the pointer without a capture", () => {
    mount(
      '<div id="a" style="position:fixed;left:0;top:0;width:50px;height:50px"></div>' +
        '<div id="b" style="position:fixed;left:200px;top:0;width:50px;height:50px"></div>',
    );
    const types = ["pointermove", "mousemove", "pointerup", "mouseup"];
    const a = record(get("#a"), types, "a:");
    const b = record(get("#b"), types, "b:");
    drag(get("#a"), get("#b"));
    expect(a).not.toContain("a:pointerup");
    expect(a).not.toContain("a:mouseup");
    expect(b.slice(-2)).toEqual(["b:pointerup", "b:mouseup"]);
    expect(b).toContain("b:pointermove");
  });

  it("runs an HTML5 drag and drop onto a zone that accepts it", () => {
    mount(
      '<div id="item" draggable="true" style="position:fixed;left:0;top:0;width:40px;height:40px">Item</div>' +
        '<div id="zone" style="position:fixed;left:200px;top:0;width:80px;height:80px"></div>',
    );
    const item = get("#item");
    const zone = get("#zone");
    const log = record(item, ["dragstart", "dragend", "mouseup"], "item:");
    const cancels = record(document, ["pointercancel", "pointerup"]);
    const zoneLog = record(zone, ["dragenter", "dragover", "drop"], "zone:");
    item.addEventListener("dragstart", (event) =>
      event.dataTransfer?.setData("text/plain", "item"),
    );
    zone.addEventListener("dragover", (event) => event.preventDefault());
    zone.addEventListener("drop", (event) => {
      zone.textContent = event.dataTransfer?.getData("text/plain") ?? "";
    });
    drag(item, zone);
    expect(zone.textContent).toBe("item");
    expect(zoneLog[0]).toBe("zone:dragenter");
    expect(zoneLog.at(-1)).toBe("zone:drop");
    expect(log).toEqual(["item:dragstart", "item:dragend"]);
    expect(cancels).toEqual(["pointercancel"]);
  });

  it("does not drop where the page does not accept it", () => {
    mount(
      '<div id="item" draggable="true" style="position:fixed;left:0;top:0;width:40px;height:40px">Item</div>' +
        '<div id="zone" style="position:fixed;left:200px;top:0;width:80px;height:80px"></div>',
    );
    const zoneLog = record(get("#zone"), ["dragenter", "dragleave", "drop"]);
    drag(get("#item"), get("#zone"));
    expect(zoneLog).toEqual(["dragenter", "dragleave"]);
  });

  it("falls back to a pointer drag when dragstart is cancelled", () => {
    mount(
      '<div id="item" draggable="true" style="position:fixed;left:0;top:0;width:40px;height:40px">Item</div>',
    );
    const item = get("#item");
    item.addEventListener("dragstart", (event) => event.preventDefault());
    const log = record(document, ["dragend", "pointerup", "pointercancel"]);
    drag(item, { dx: 50, dy: 0 });
    expect(log).toEqual(["pointerup"]);
  });
});
