import { afterEach, describe, expect, it } from "vitest";
import { accessibleName, resolveTarget, roleOf } from "./resolve";
import type { Target, Vid } from "@virta/schema";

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

function target(vid: string, fallback?: Target["fallback"]): Target {
  return { vid: vid as Vid, fallback };
}

function byId(id: string): Element | null {
  return document.getElementById(id);
}

describe("resolveTarget paths", () => {
  it("finds the element by data-vid", () => {
    mount('<button id="a" data-vid="aaaa0001">Save</button>');
    expect(resolveTarget(document, target("aaaa0001"))).toEqual({ element: byId("a"), via: "vid" });
  });

  it("falls back to role and accessible name", () => {
    mount('<button id="a">Other</button><button id="b" aria-label="Close dialog">x</button>');
    const result = resolveTarget(
      document,
      target("gone0001", { role: "button", name: "Close dialog" }),
    );
    expect(result).toEqual({ element: byId("b"), via: "role" });
  });

  it("matches a role without a name and implicit roles of form controls", () => {
    mount('<p>Intro</p><label>Email <input id="email" type="email"></label>');
    expect(resolveTarget(document, target("gone0001", { role: "textbox" }))?.element).toBe(
      byId("email"),
    );
    expect(
      resolveTarget(document, target("gone0001", { role: "textbox", name: "Email" }))?.element,
    ).toBe(byId("email"));
  });

  it("falls back to normalized visible text, picking the interactive element", () => {
    mount('<div><span><button id="a">Save\n   changes </button></span></div>');
    const result = resolveTarget(document, target("gone0001", { text: "  Save changes" }));
    expect(result).toEqual({ element: byId("a"), via: "text" });
  });

  it("ignores hidden elements when matching text", () => {
    mount('<button style="display:none">Buy</button><button id="b">Buy</button>');
    expect(resolveTarget(document, target("gone0001", { text: "Buy" }))?.element).toBe(byId("b"));
  });

  it("skips hidden and aria-hidden elements when matching a role", () => {
    mount(
      '<button style="display:none">Menu</button><div aria-hidden="true"><button>Menu</button></div><button id="b">Menu</button>',
    );
    const result = resolveTarget(document, target("gone0001", { role: "button", name: "Menu" }));
    expect(result?.element).toBe(byId("b"));
  });

  it("falls back to the CSS selector", () => {
    mount('<ul><li>One</li><li id="b" class="item">Two</li></ul>');
    const result = resolveTarget(document, target("gone0001", { css: "li.item" }));
    expect(result).toEqual({ element: byId("b"), via: "css" });
  });

  it("treats an invalid CSS selector as a miss", () => {
    mount("<p>x</p>");
    expect(resolveTarget(document, target("gone0001", { css: "p[" }))).toBeNull();
  });

  it("returns null when nothing matches or there is no fallback", () => {
    mount("<p>x</p>");
    expect(resolveTarget(document, target("gone0001"))).toBeNull();
    expect(
      resolveTarget(document, target("gone0001", { role: "button", text: "Nope", css: "#nope" })),
    ).toBeNull();
  });
});

describe("resolveTarget ordering", () => {
  it("prefers the vid over every fallback", () => {
    mount('<button id="a" data-vid="aaaa0001">A</button><button id="b">B</button>');
    const result = resolveTarget(
      document,
      target("aaaa0001", { role: "button", name: "B", text: "B", css: "#b" }),
    );
    expect(result).toEqual({ element: byId("a"), via: "vid" });
  });

  it("tries role, then text, then css", () => {
    mount('<a id="r" href="#">Go</a><span id="t">Next</span><em id="c">Last</em>');
    const all = { role: "link", name: "Go", text: "Next", css: "#c" };
    expect(resolveTarget(document, target("gone0001", all))?.via).toBe("role");
    expect(resolveTarget(document, target("gone0001", { ...all, name: "Stop" }))?.element).toBe(
      byId("t"),
    );
    expect(
      resolveTarget(document, target("gone0001", { ...all, name: "Stop", text: "Stop" }))?.element,
    ).toBe(byId("c"));
  });

  it("prefers the vid-carrying button over the span holding its text", () => {
    mount('<button id="a" data-vid="bbbb0002"><span>Save</span></button>');
    const result = resolveTarget(document, target("aaaa0001", { text: "Save" }));
    expect(result).toEqual({ element: byId("a"), via: "text", proposedVid: "bbbb0002" });
  });

  it("picks the innermost interactive, else outermost vid-carrying, else innermost nested match", () => {
    mount(
      '<div data-vid="cccc0003"><button id="b"><span data-vid="dddd0004">One</span></button></div>',
    );
    expect(resolveTarget(document, target("gone0001", { text: "One" }))?.element).toBe(byId("b"));
    mount('<div id="d" data-vid="eeee0005"><p data-vid="ffff0006"><span>Two</span></p></div>');
    expect(resolveTarget(document, target("gone0001", { text: "Two" }))).toEqual({
      element: byId("d"),
      via: "text",
      proposedVid: "eeee0005",
    });
    mount('<div><p><span id="s">Three</span></p></div>');
    expect(resolveTarget(document, target("gone0001", { text: "Three" }))?.element).toBe(byId("s"));
  });

  it("picks the first element in document order when text is ambiguous", () => {
    mount('<button id="a">Delete</button><button id="b">Delete</button>');
    expect(resolveTarget(document, target("gone0001", { text: "Delete" }))?.element).toBe(
      byId("a"),
    );
  });
});

describe("repair proposals", () => {
  it("proposes the vid of an element found through a fallback", () => {
    mount('<button id="a" data-vid="bbbb0002">Save</button>');
    const result = resolveTarget(document, target("aaaa0001", { text: "Save" }));
    expect(result).toEqual({ element: byId("a"), via: "text", proposedVid: "bbbb0002" });
  });

  it("proposes nothing for elements without a vid (created by JS)", () => {
    const container = mount("");
    const button = document.createElement("button");
    button.textContent = "Save";
    container.append(button);
    const result = resolveTarget(document, target("aaaa0001", { text: "Save" }));
    expect(result).toEqual({ element: button, via: "text" });
    expect(result).not.toHaveProperty("proposedVid");
  });

  it("proposes nothing when the vid itself matched", () => {
    mount('<button data-vid="aaaa0001">Save</button>');
    expect(resolveTarget(document, target("aaaa0001"))).not.toHaveProperty("proposedVid");
  });
});

describe("roles and accessible names", () => {
  it("reads explicit roles and common implicit ones", () => {
    const container = mount(
      '<div role="tab switch"></div><input type="checkbox"><select></select><a>plain</a><img alt="">',
    );
    expect([...container.children].map(roleOf)).toEqual([
      "tab",
      "checkbox",
      "combobox",
      null,
      "presentation",
    ]);
  });

  it("names from content recursively, with descendant alt and aria-label", () => {
    const container = mount(
      '<button><img alt="Save"></button><button><svg aria-label="Close"></svg></button><button>Go <span hidden>secret</span><b>now</b></button>',
    );
    expect([...container.querySelectorAll("button")].map(accessibleName)).toEqual([
      "Save",
      "Close",
      "Go now",
    ]);
    expect(
      resolveTarget(document, target("gone0001", { role: "button", name: "Save" }))?.element,
    ).toBe(container.querySelector("button"));
  });

  it("names through display: contents wrappers", () => {
    const container = mount('<button><span style="display:contents">Save</span></button>');
    expect(
      resolveTarget(document, target("gone0001", { role: "button", name: "Save" }))?.element,
    ).toBe(container.querySelector("button"));
  });

  it("computes names from labelledby, label, value and title", () => {
    const container = mount(
      '<span id="l">Full name</span><input aria-labelledby="l"><label for="n">Nick</label><input id="n"><input type="submit" value="Send"><div title="Tip"></div>',
    );
    expect([...container.querySelectorAll("input, div")].map(accessibleName)).toEqual([
      "Full name",
      "Nick",
      "Send",
      "Tip",
    ]);
  });
});
