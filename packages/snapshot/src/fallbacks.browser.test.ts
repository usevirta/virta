import { afterEach, describe, expect, it } from "vitest";
import { quickAction, quickStates } from "./editing";
import { fallbacksFor, targetFor, uniqueSelector } from "./fallbacks";
import { quickElement } from "./quick-element";
import { resolveTarget } from "./resolve";
import type { TargetFallback } from "@virta/schema";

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

const LIST = `
  <ul class="items">
    <li><span>One</span><button type="button">Edit</button></li>
    <li><span>Two</span><button type="button">Edit</button></li>
    <li><span>Two</span><button type="button" id="dup">Edit</button></li>
  </ul>
  <p id="dup">Duplicate id <a href="#y">Back</a></p>
  <section id="only"><div><a href="#x">Go</a></div></section>
  <input aria-label="Search">`;

describe("uniqueSelector", () => {
  it("selects exactly the element, for every element of the page", () => {
    const root = mount(LIST);
    for (const element of root.querySelectorAll("*")) {
      const selector = uniqueSelector(element);
      expect(selector).not.toBeNull();
      const found = document.querySelectorAll(selector!);
      expect(found).toHaveLength(1);
      expect(found[0]).toBe(element);
    }
  });

  it("anchors on a unique id and skips duplicated ones", () => {
    const root = mount(LIST);
    expect(uniqueSelector(root.querySelector("#only")!)).toBe("#only");
    // Two elements share the id "dup": it is not used.
    expect(uniqueSelector(root.querySelector("button#dup")!)).not.toContain("#dup");
  });

  it("gives null for an element outside the document", () => {
    expect(uniqueSelector(document.createElement("div"))).toBeNull();
  });
});

describe("fallbacksFor", () => {
  it("keeps role, name and text only when they designate the element alone", () => {
    const root = mount(LIST);
    // Three "Edit" buttons: only the selector tells them apart, the first one included.
    for (const button of root.querySelectorAll("button")) {
      expect(fallbacksFor(button)).toEqual({ css: expect.any(String) as string });
    }
    expect(fallbacksFor(root.querySelector("input")!)).toMatchObject({
      role: "textbox",
      name: "Search",
    });
    // A text nested in its own element (the link inside the paragraph) still designates one.
    expect(fallbacksFor(root.querySelector("#only a")!)).toMatchObject({
      role: "link",
      name: "Go",
      text: "Go",
    });
  });

  it("resolves back to the element through each fallback alone", () => {
    const root = mount(LIST);
    for (const element of root.querySelectorAll("button, a, input, span")) {
      const fallback = fallbacksFor(element) ?? {};
      for (const key of ["role", "text", "css"] as const) {
        if (fallback[key] === undefined) continue;
        const only: TargetFallback =
          key === "role" ? { role: fallback.role, name: fallback.name } : { [key]: fallback[key] };
        expect(resolveTarget(document, { fallback: only })?.element).toBe(element);
      }
    }
  });

  it("still finds the recorded row after the rows are reordered", () => {
    const root = mount(
      '<ul><li><button id="edit-a">Edit</button></li><li><button id="edit-b">Edit</button></li></ul>',
    );
    const target = targetFor(root.querySelector("#edit-a")!);
    expect(target).toEqual({ fallback: { css: "#edit-a" } });
    // The rows swap: "Edit" now first finds the other button, the id still the recorded one.
    const list = root.querySelector("ul")!;
    list.append(list.firstElementChild!);
    expect(resolveTarget(document, target!)?.element).toBe(root.querySelector("#edit-a"));
  });
});

describe("targetFor", () => {
  it("uses the element's vid, or its fallbacks alone without a vid", () => {
    const root = mount('<button data-vid="save0001">Save</button><button>New</button>');
    const [withVid, without] = root.querySelectorAll("button");
    expect(targetFor(withVid!)).toMatchObject({ vid: "save0001" });
    const fallbackOnly = targetFor(without!);
    expect(fallbackOnly).not.toHaveProperty("vid");
    // A fallback match for an element without vid proposes no repair.
    expect(resolveTarget(document, fallbackOnly!)).toEqual({ element: without, via: "role" });
    expect(targetFor(document.createElement("button"))).toBeNull();
  });

  it("never takes a page element whose vid is 00000000 for an element without one", () => {
    const root = mount(
      '<button data-vid="00000000">Zero</button><button id="created">Created by js</button>',
    );
    const target = targetFor(root.querySelector("#created")!);
    expect(target).not.toHaveProperty("vid");
    expect(resolveTarget(document, target!)?.element).toBe(root.querySelector("#created"));
    expect(targetFor(root.querySelector("button")!)).toMatchObject({ vid: "00000000" });
  });
});

it("uses the frame menu's target and available presets for details and inputs", () => {
  const box = mount('<details id="cart"><summary>Cart</summary></details><input type="password">');
  const details = box.querySelector("details")!;
  const password = box.querySelector("input")!;
  const kinds = (element: Element) => {
    const { inputType, toggle, open } = quickElement(element);
    return quickStates(element.localName, inputType, toggle, open);
  };
  expect(kinds(password)).toEqual(["hover", "focus"]);
  expect(kinds(details)).toContain("open");
  const target = { fallback: { css: uniqueSelector(details)! } };
  expect(
    quickAction("open", target, details.localName, !!quickElement(details).implicitSummary, ""),
  ).toEqual({
    t: "click",
    target: { fallback: { css: "#cart > summary:first-of-type" } },
  });
  details.open = true;
  expect(kinds(details)).not.toContain("open");
});
