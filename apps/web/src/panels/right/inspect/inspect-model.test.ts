import { readDeclarations } from "@virta/render/managed-css";
import { describe, expect, it } from "vitest";
import {
  componentOrigin,
  computedCssText,
  declarationOf,
  displayedSnippet,
  isDefaultValue,
  MAX_SNIPPET_LENGTH,
  pickableElements,
  sourceSnippet,
  tokensIn,
  unboundDeclarations,
} from "./inspect-model";

const BREAKPOINTS = {
  breakpoints: [{ id: "desktop", name: "Desktop", width: 1440 }],
  defaultBreakpointId: "desktop",
};

describe("unboundDeclarations", () => {
  it("flags literal values written in managedCss and keeps token-bound ones", () => {
    const managedCss = `.virta-b2c3d4e5 {
      color: #1a1a1a;
      background-color: var(--surface);
      padding: 12px 16px;
      gap: var(--space-2);
      border-radius: calc(var(--radius) * 2);
      font-size: 14px !important;
      display: flex;
      width: 240px;
      margin: 0;
      border-color: transparent;
    }`;
    const declarations = readDeclarations(managedCss, "b2c3d4e5", "desktop", BREAKPOINTS);
    expect([...unboundDeclarations(declarations)].sort()).toEqual([
      "color",
      "font-size",
      "padding",
    ]);
  });

  it("flags nothing when every themeable value uses a token", () => {
    expect(
      unboundDeclarations({ color: "var(--text)", "box-shadow": "var(--shadow-md)" }).size,
    ).toBe(0);
  });
});

describe("tokensIn and declarationOf", () => {
  it("lists var() references once, fallbacks included", () => {
    expect(tokensIn("var(--a) var( --b, var(--a))")).toEqual(["--a", "--b"]);
  });

  it("finds the declaration of a longhand through its shorthand", () => {
    const declarations = { padding: "var(--space-3)", border: "1px solid #ccc" };
    expect(declarationOf("padding-left", declarations)).toEqual({
      property: "padding",
      value: "var(--space-3)",
    });
    expect(declarationOf("border-top-color", declarations)?.property).toBe("border");
    expect(declarationOf("color", declarations)).toBeNull();
  });
});

const HTML =
  '<main data-vid="mc8r3t2n"><acme-card data-vid="cd4r9t2a" tone="soft">' +
  '<h2 class="title virta-tl2y8c4r" data-vid="tl2y8c4r">Your <b>cart</b></h2></acme-card>' +
  "<p data-vid='pp4r9t2a'>Plain</p></main>";

describe("source snippet, origin and picker", () => {
  it("cuts the element from the source without data-vid", () => {
    expect(sourceSnippet(HTML, "tl2y8c4r")).toBe('<h2 class="title">Your <b>cart</b></h2>');
    expect(sourceSnippet(HTML, "pp4r9t2a")).toBe("<p>Plain</p>");
    expect(sourceSnippet(HTML, "zzzzzzzz")).toBeNull();
  });

  it("strips only real attributes, quoted or not, and never cuts the copy", () => {
    const html =
      "<div data-vid=ab12cd34 class=virta-ab12cd34 title=\" data-vid=x class='virta-y'\">" +
      "<p class='lead virta-pp12cd34' data-vid='pp12cd34'>data-vid=\"z\" class=\"virta-z\"</p>" +
      `<i data-vid="ii12cd34">${"x".repeat(MAX_SNIPPET_LENGTH)}</i></div>`;
    const snippet = sourceSnippet(html, "ab12cd34")!;
    expect(snippet).toBe(
      "<div title=\" data-vid=x class='virta-y'\">" +
        '<p class="lead">data-vid="z" class="virta-z"</p>' +
        `<i>${"x".repeat(MAX_SNIPPET_LENGTH)}</i></div>`,
    );
    expect(displayedSnippet(snippet)).toHaveLength(MAX_SNIPPET_LENGTH + 2);
  });

  it("finds the closest custom element", () => {
    expect(componentOrigin(HTML, "tl2y8c4r")).toEqual({ tag: "acme-card", self: false });
    expect(componentOrigin(HTML, "cd4r9t2a")).toEqual({ tag: "acme-card", self: true });
    expect(componentOrigin(HTML, "pp4r9t2a")).toBeNull();
  });

  it("lists the elements with their first authored class", () => {
    expect(pickableElements(HTML).map((e) => [e.vid, e.tag, e.className])).toEqual([
      ["mc8r3t2n", "main", null],
      ["cd4r9t2a", "acme-card", null],
      ["tl2y8c4r", "h2", "title"],
      ["pp4r9t2a", "p", null],
    ]);
  });
});

describe("computed values", () => {
  it("hides defaults and layout properties the element's display does not use", () => {
    const block = { display: "block" };
    expect(isDefaultValue("flex-direction", "column", block)).toBe(true);
    expect(isDefaultValue("flex-direction", "column", { display: "flex" })).toBe(false);
    expect(isDefaultValue("grid-template-columns", "100px", { display: "flex" })).toBe(true);
    expect(isDefaultValue("flex-grow", "0", block)).toBe(true);
    expect(isDefaultValue("margin-top", "0px", block)).toBe(true);
    expect(isDefaultValue("color", "rgb(0, 0, 0)", block)).toBe(false);
    expect(isDefaultValue("border-top-color", "rgb(0, 0, 0)", { "border-top-width": "0px" })).toBe(
      true,
    );
  });

  it("writes one commented block per group with values", () => {
    const text = computedCssText({ display: "flex", "row-gap": "0px", color: "rgb(0, 0, 0)" }, [
      { title: "Layout", properties: ["display", "row-gap"] },
      { title: "Size", properties: ["width"] },
      { title: "Typography", properties: ["color"] },
    ]);
    expect(text).toBe(
      "/* Layout */\n  display: flex;\n  row-gap: 0px;\n/* Typography */\n  color: rgb(0, 0, 0);",
    );
  });
});
