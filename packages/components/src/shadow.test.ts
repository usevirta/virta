import { describe, expect, it } from "vitest";
import { compileComponents } from "./definition";
import { LIMITS } from "./diagnostics";
import { deriveVid, expandHtml } from "./expand";
import { lightComponentCss } from "./styles";

// Pure: runs in Node and in Chromium with byte-identical output.

describe("lightComponentCss", () => {
  it.each([
    [":host { display: block }", "v-button { display: block }"],
    [":host([size=lg]) .label { gap: 2px }", "v-button:is([size=lg]) .label { gap: 2px }"],
    [":HOST(.a, :not([x])) b {}", "v-button:is(.a, :not([x])) b {}"],
    [
      ':host-context(.dark) {} .x::after { content: ":host" } /* :host */',
      ':host-context(.dark) {} .x::after { content: ":host" } /* :host */',
    ],
    ["v-button[size=lg] {}", "v-button[size=lg] {}"],
  ])("%s", (css, expected) => {
    expect(lightComponentCss("v-button", css)).toBe(expected);
  });
});

describe("expandHtml (shadow encapsulation)", () => {
  const { components, diagnostics } = compileComponents([
    {
      tag: "v-card",
      encapsulation: "shadow",
      props: [{ name: "title", type: "string" }],
      slots: [{ name: "" }, { name: "footer" }],
      css: ":host([size=lg]) h2 { font-size: 2em } .x::after { content: '</style>' }",
      template:
        '<h2 data-vid="t0000001">{{title}}</h2><slot><i>empty</i></slot><slot name="footer"></slot>',
    },
  ]);

  it("renders a declarative shadow root with native slots and escaped CSS", () => {
    expect(diagnostics).toEqual([]);
    const { html } = expandHtml(
      '<v-card data-vid="a8f2k1m4" title="Hi"><p>body</p><b slot="footer">f</b></v-card>',
      components,
    );
    expect(html).toBe(
      `<v-card data-vid="a8f2k1m4" title="Hi"><template shadowrootmode="open"><style>:host([size=lg]) h2 { font-size: 2em } .x::after { content: '\\3c /style>' }</style><h2 data-vid="${deriveVid("a8f2k1m4", "t0000001")}" data-virta-part="t0000001">Hi</h2><slot data-virta-part=""><i data-virta-part="">empty</i></slot><slot name="footer" data-virta-part=""></slot></template><p>body</p><b slot="footer">f</b></v-card>`,
    );
  });

  it("expands light instances nested in the shadow template", () => {
    const nested = compileComponents([
      { tag: "v-icon", template: "<i>i</i>" },
      { tag: "v-shell", encapsulation: "shadow", template: "<v-icon></v-icon>" },
    ]).components;
    expect(expandHtml("<v-shell></v-shell>", nested, { markers: false }).html).toBe(
      '<v-shell><template shadowrootmode="open"><v-icon><i>i</i></v-icon></template></v-shell>',
    );
  });
});

describe("expandHtml budget (shadow encapsulation)", () => {
  // An empty template with a large stylesheet: each instance copies the CSS into its root.
  const css = `.a { color: red; } /*${"x".repeat(1_000_000)}*/`;
  const { components } = compileComponents([
    { tag: "v-heavy", encapsulation: "shadow", css, template: "" },
    { tag: "v-many", template: "<v-heavy></v-heavy>".repeat(20) },
  ]);

  it("charges the shadow root and its CSS against the root budget", () => {
    const { diagnostics, html } = expandHtml("<v-many></v-many>", components);
    const copies = Math.floor(LIMITS.maxExpandedBytes / css.length);
    expect(diagnostics.map((d) => d.code)).toEqual(Array(20 - copies).fill("budget_exceeded"));
    expect(html.length).toBeLessThan(LIMITS.maxExpandedBytes + 1024);
  });

  it("caps the output of one call across roots", () => {
    const { diagnostics, html } = expandHtml("<v-heavy></v-heavy>".repeat(40), components);
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(new Set(diagnostics.map((d) => d.code))).toEqual(new Set(["budget_exceeded"]));
    expect(html.length).toBeLessThan(LIMITS.maxOutputLength + 4096);
  });
});

describe("expandHtml (light components in declarative shadow roots)", () => {
  it("copies the light component CSS into each shadow root, once per root", () => {
    const { components } = compileComponents([
      {
        tag: "v-shell",
        encapsulation: "shadow",
        css: ":host { display: block }",
        template: "<v-chip></v-chip><v-chip></v-chip><v-plain></v-plain>",
      },
      { tag: "v-chip", css: ":host([on]) .c { color: red }", template: '<span class="c">c</span>' },
      { tag: "v-plain", template: "<b>p</b>" },
    ]);
    const { html } = expandHtml("<v-shell></v-shell><v-shell></v-shell>", components, {
      markers: false,
    });
    const root =
      '<template shadowrootmode="open"><style>:host { display: block }</style><style data-virta-component="v-chip">v-chip:is([on]) .c { color: red }</style><v-chip><span class="c">c</span></v-chip><v-chip><span class="c">c</span></v-chip><v-plain><b>p</b></v-plain></template>';
    expect(html).toBe(`<v-shell>${root}</v-shell><v-shell>${root}</v-shell>`);
  });
});
