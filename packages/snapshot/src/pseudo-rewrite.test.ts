import { describe, expect, it } from "vitest";
import { forceClass, rewriteSelector } from "./pseudo-rewrite";

describe("rewriteSelector", () => {
  it("replaces each user-action pseudo-class with its class", () => {
    expect(rewriteSelector("button:hover")).toBe("button.virta-force-hover");
    expect(rewriteSelector("a:focus, a:active")).toBe("a.virta-force-focus, a.virta-force-active");
    expect(rewriteSelector(".card:hover .title")).toBe(".card.virta-force-hover .title");
    expect(rewriteSelector(":host(:hover)")).toBe(":host(.virta-force-hover)");
    expect(rewriteSelector("&:HOVER")).toBe("&.virta-force-hover");
  });

  it("copies only the selectors of a list that use a state", () => {
    expect(rewriteSelector("a:hover, .x, b:focus")).toBe(
      "a.virta-force-hover, b.virta-force-focus",
    );
    expect(rewriteSelector("a, .x")).toBeNull();
    // Below a rewritten parent rule every selector applies in the forced state.
    expect(rewriteSelector("& .x, &:focus", true)).toBe("& .x, &.virta-force-focus");
  });

  it("never copies a state inside :not()", () => {
    expect(rewriteSelector("input:not(:focus-visible)")).toBeNull();
    expect(rewriteSelector(".menu:not(:hover) .sub, .menu:hover .sub")).toBe(
      ".menu.virta-force-hover .sub",
    );
    expect(rewriteSelector("a:is(:not(:hover), .x)")).toBeNull();
    expect(rewriteSelector("a:not(.x):hover")).toBe("a:not(.x).virta-force-hover");
    expect(rewriteSelector("a:not(:hover)", true)).toBeNull();
  });

  it("keeps the other arguments of :is(), :where() and :has() from matching", () => {
    expect(rewriteSelector(":is(:hover, .x) > b")).toBe(":is(.virta-force-hover, .x:not(*)) > b");
    expect(rewriteSelector("a:where(.x, :focus)")).toBe("a:where(.x:not(*), .virta-force-focus)");
    expect(rewriteSelector(".card:has(> a:hover, img)")).toBe(
      ".card:has(> a.virta-force-hover, img:not(*))",
    );
    expect(rewriteSelector(":is(.x, .y)")).toBeNull();
    expect(rewriteSelector("li:nth-child(2 of :hover)")).toBe(
      "li:nth-child(2 of .virta-force-hover)",
    );
  });

  it("tells :focus from the pseudo-classes it prefixes", () => {
    expect(rewriteSelector("form:focus-within")).toBe("form.virta-force-focus-within");
    expect(rewriteSelector("a:focus-visible")).toBe("a.virta-force-focus-visible");
    expect(rewriteSelector("a:focused")).toBeNull();
  });

  it("returns null for selectors without those pseudo-classes", () => {
    expect(rewriteSelector("a:visited, li:first-child, p::before, ::slotted(b)")).toBeNull();
    expect(rewriteSelector("::slotted(b:hover)")).toBe("::slotted(b.virta-force-hover)");
  });

  it("leaves escaped characters and strings alone", () => {
    expect(rewriteSelector(".hover\\:underline:hover")).toBe(
      ".hover\\:underline.virta-force-hover",
    );
    expect(rewriteSelector(".md\\:hover\\:x")).toBeNull();
    expect(rewriteSelector('[title=":hover"]')).toBeNull();
    expect(rewriteSelector("[title='a\\':hover']:focus")).toBe(
      "[title='a\\':hover'].virta-force-focus",
    );
  });

  it("names the classes after the states", () => {
    expect(forceClass("focus-visible")).toBe("virta-force-focus-visible");
  });
});
