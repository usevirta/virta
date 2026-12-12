import { afterEach, describe, expect, it } from "vitest";
import { createHtmlAttributes } from "./html-attrs";

const root = document.documentElement;
afterEach(() => {
  for (const name of root.getAttributeNames()) {
    if (name.startsWith("data-")) root.removeAttribute(name);
  }
});

describe("createHtmlAttributes", () => {
  it("replaces the composed token attributes as a whole, leaving others alone", () => {
    root.setAttribute("data-mode-theme", "light");
    root.setAttribute("data-flag-beta", "true");
    root.setAttribute("data-virta-snapshot", "{}");
    const set = createHtmlAttributes(document);
    // Set by the page after the runtime started: not a token attribute.
    root.setAttribute("data-page", "mine");
    set({ "data-mode-theme": "dark", "data-virta-x": "1", "data-bad name": "x", "data-n": 3 });
    expect(root.getAttribute("data-mode-theme")).toBe("dark");
    expect(root.hasAttribute("data-flag-beta")).toBe(false);
    expect(root.getAttribute("data-virta-snapshot")).toBe("{}");
    expect(root.hasAttribute("data-virta-x")).toBe(false);
    expect(root.hasAttribute("data-n")).toBe(false);
    expect(root.getAttribute("data-page")).toBe("mine");
    set({});
    expect(root.hasAttribute("data-mode-theme")).toBe(false);
    set(null);
    expect(root.getAttribute("data-page")).toBe("mine");
  });

  it("takes every name a token set can give: underscores, repeated dashes, uppercase ids", () => {
    const set = createHtmlAttributes(document);
    const names = [
      "data-mode-color_scheme",
      "data-my_flag",
      "data-a--b",
      "data--x",
      "data-mode-AbC_-9",
    ];
    set(Object.fromEntries(names.map((name) => [name, "on"])));
    for (const name of names) expect(root.getAttribute(name)).toBe("on");
    set({ "data-mode-color_scheme": "dark" });
    expect(root.getAttribute("data-mode-color_scheme")).toBe("dark");
    for (const name of names.slice(1)) expect(root.hasAttribute(name)).toBe(false);
    set({ "data-VIRTA-x": "1", "data-a b": "1", "data-ü": "1" });
    expect(root.getAttributeNames().filter((name) => name.startsWith("data-"))).toEqual([]);
  });
});
