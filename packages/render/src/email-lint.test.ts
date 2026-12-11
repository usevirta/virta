import { describe, expect, it } from "vitest";
import { EMAIL_RULES, emailLint, type EmailSource } from "./email-lint";

const EMPTY: EmailSource = { html: "", css: "", js: "", managedCss: "" };
const lint = (source: Partial<EmailSource>, isToken?: (name: string) => boolean) =>
  emailLint("email", { ...EMPTY, ...source }, { isToken });
const rules = (source: Partial<EmailSource>, isToken?: (name: string) => boolean) =>
  lint(source, isToken).map((warning) => warning.rule);

describe("emailLint", () => {
  it("finds nothing in a plain table email", () => {
    const html = [
      '<table role="presentation" data-vid="tb1a2b3c" style="width: 600px; background: #fff">',
      '  <tr><td style="padding: 16px; font-family: Georgia, serif">Hello</td></tr>',
      "</table>",
    ].join("\n");
    expect(
      lint({ html, css: "td { color: var(--color-ink); }" }, (n) => n === "--color-ink"),
    ).toEqual([]);
  });

  it("reports nothing for pages other than email", () => {
    const source = { ...EMPTY, html: "<my-card></my-card><script>x()</script>", js: "go()" };
    expect(emailLint("screen", source)).toEqual([]);
    expect(emailLint("fragment", source)).toEqual([]);
  });

  it("reports JavaScript: page script, script tags, handlers and javascript: links", () => {
    const warnings = lint({
      html: '<a href="javascript:void(0)" data-vid="ab1c2d3e">Go</a>\n<button onclick="go()">x</button>\n<script>go()</script>',
      js: "\n\n  console.info(1);\n",
    });
    expect(warnings.map((w) => [w.rule, w.field, w.subject, w.startLine])).toEqual([
      ["javascript", "html", "href", 1],
      ["javascript", "html", "onclick", 2],
      ["javascript", "html", "script", 3],
      ["javascript", "js", "script", 3],
    ]);
    expect(warnings[0]?.vid).toBe("ab1c2d3e");
    expect(warnings[3]).toMatchObject({ startColumn: 3, endColumn: 19 });
  });

  it("reports custom elements with their start tag", () => {
    const [warning] = lint({
      html: '<div>\n  <acme-card data-vid="cd1e2f3g"></acme-card>\n</div>',
    });
    expect(warning).toMatchObject({
      rule: "custom-element",
      subject: "acme-card",
      vid: "cd1e2f3g",
      startLine: 2,
      startColumn: 3,
    });
  });

  it("reports grid layout", () => {
    expect(rules({ css: ".a { display: grid; }\n.b { display: inline-grid; }" })).toEqual([
      "grid",
      "grid",
    ]);
    expect(rules({ css: ".a { grid-template-columns: 1fr 1fr; }" })).toEqual(["grid"]);
    expect(rules({ css: ".a { display: flex; }" })).toEqual([]);
  });

  it("reports position other than static", () => {
    expect(rules({ css: ".a { position: absolute; top: 0; }" })).toEqual(["position"]);
    expect(rules({ css: ".a { position: sticky; }" })).toEqual(["position"]);
    expect(rules({ css: ".a { position: static; }" })).toEqual([]);
  });

  it("reports float", () => {
    expect(rules({ css: "img { float: left; }" })).toEqual(["float"]);
    expect(rules({ css: "img { float: none; }" })).toEqual([]);
  });

  it("reports flex gap", () => {
    expect(rules({ css: ".row { display: flex; gap: 8px; column-gap: 4px; }" })).toEqual([
      "flex-gap",
      "flex-gap",
    ]);
  });

  it("reports custom properties and variables export cannot resolve", () => {
    const isToken = (name: string) => name === "--color-brand";
    // A project variable is resolved at export.
    expect(rules({ css: ".a { color: var(--color-brand); }" }, isToken)).toEqual([]);
    expect(rules({ css: ".a { color: var(--missing, red); }" }, isToken)).toEqual([
      "unresolved-variable",
    ]);
    // A property the page declares is reported where it is declared, not at each use.
    expect(rules({ css: ":root { --gap: 8px; }\n.a { margin: var(--gap); }" }, isToken)).toEqual([
      "custom-property",
    ]);
  });

  it("reports color-mix() and web fonts", () => {
    expect(rules({ css: ".a { color: color-mix(in srgb, red 50%, white); }" })).toEqual([
      "color-mix",
    ]);
    expect(
      rules({ css: '@import url("https://fonts.example/a.css");\n@font-face { font-family: X; }' }),
    ).toEqual(["web-font", "web-font"]);
  });

  it("reads style attributes, style elements and the managed sheet", () => {
    const style = lint({ html: '<p data-vid="pq1r2s3t" style="position: relative">x</p>' });
    expect(style).toMatchObject([
      { rule: "position", field: "html", subject: "position", vid: "pq1r2s3t", startLine: 1 },
    ]);
    const [element] = lint({ html: "<p>x</p>\n<style>\n  .a { display: grid; }\n</style>" });
    expect(element).toMatchObject({ rule: "grid", field: "html", startLine: 3, startColumn: 8 });
    const [managed] = lint({
      managedCss:
        ".virta-mn1b2v3c {\n  gap: 12px;\n}\n@media (max-width: 390px) {\n  .virta-mn1b2v3c { float: right; }\n}",
    });
    expect(managed).toMatchObject({
      rule: "flex-gap",
      field: "managedCss",
      vid: "mn1b2v3c",
      startLine: 2,
      startColumn: 3,
    });
    expect(
      lint({
        managedCss: "@media (max-width: 390px) {\n  .virta-mn1b2v3c { float: right; }\n}",
      })[0],
    ).toMatchObject({ rule: "float", vid: "mn1b2v3c", startLine: 2 });
  });

  it("skips a sheet that does not parse", () => {
    expect(lint({ css: ".a { display: grid; " })).toEqual([]);
  });

  it("flags event handlers and javascript: URLs only where they run", () => {
    expect(rules({ html: '<div onion="1" one="2" data-on="3">x</div>' })).toEqual([]);
    expect(rules({ html: '<p title="javascript: is a word">x</p>' })).toEqual([]);
    expect(rules({ html: '<img src="a.png" onerror="x()">' })).toEqual(["javascript"]);
    // Browsers drop tabs and newlines from the scheme and trim leading spaces.
    expect(rules({ html: '<a href=" java\tscr\nipt:go()">Go</a>' })).toEqual(["javascript"]);
    expect(rules({ html: '<form action="javascript:go()"></form>' })).toEqual(["javascript"]);
    expect(rules({ html: '<button formaction="JAVASCRIPT:go()">x</button>' })).toEqual([
      "javascript",
    ]);
  });

  it("does not take SVG and MathML dashed names for custom elements", () => {
    expect(
      rules({
        html: '<svg><font-face font-family="X"></font-face><missing-glyph></missing-glyph></svg>',
      }),
    ).toEqual([]);
    expect(rules({ html: "<math><annotation-xml></annotation-xml></math>" })).toEqual([]);
    expect(rules({ html: "<font-face></font-face><acme-card></acme-card>" })).toEqual([
      "custom-element",
    ]);
  });

  it("keeps the last warnings of a sheet that does not parse", () => {
    const previous = lint({
      css: ".a { display: grid; }",
      managedCss: ".virta-mn1b2v3c { gap: 4px; }",
    });
    expect(previous.map((w) => w.rule)).toEqual(["grid", "flex-gap"]);
    const typing = emailLint(
      "email",
      { ...EMPTY, css: ".a { display: grid; ", managedCss: ".virta-mn1b2v3c { float: left; }" },
      { previous },
    );
    // The broken sheet keeps its warning; the sheet that parses is read again.
    expect(typing.map((w) => [w.field, w.rule])).toEqual([
      ["css", "grid"],
      ["managedCss", "float"],
    ]);
  });

  it("does not count a script of comments and blank lines as JavaScript", () => {
    expect(rules({ js: "  \n// later\n/* a\n   b */\n" })).toEqual([]);
    const [warning] = lint({ js: "// setup\n/* x */  init();\n" });
    expect(warning).toMatchObject({
      rule: "javascript",
      startLine: 2,
      startColumn: 10,
      endColumn: 17,
    });
  });

  it("lists every rule once", () => {
    expect(new Set(EMAIL_RULES).size).toBe(EMAIL_RULES.length);
  });
});
