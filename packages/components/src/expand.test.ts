import { describe, expect, it } from "vitest";
import { compileComponents } from "./definition";
import { LIMITS } from "./diagnostics";
import { deriveVid, expandHtml } from "./expand";
import type { ComponentDefinitionInput } from "./definition";

// Pure expansion: these tests run in Node and in Chromium and must give byte-identical output.

function expand(definitions: ComponentDefinitionInput[], html: string, markers = false) {
  const { components, diagnostics } = compileComponents(definitions);
  expect(diagnostics).toEqual([]);
  return expandHtml(html, components, { markers });
}

const button: ComponentDefinitionInput = {
  tag: "v-button",
  props: [
    { name: "label", type: "string", default: "Send" },
    { name: "disabled", type: "boolean" },
  ],
  variants: [{ name: "size", values: ["md", "sm", "lg"] }],
  slots: [{ name: "icon" }, { name: "" }],
  template:
    '<button class="btn btn-{{size}}" data-disabled="{{disabled}}"><slot name="icon"><i>*</i></slot><span>{{label}}</span><slot></slot></button>',
};

describe("expandHtml", () => {
  it("renders disabled and required by presence only when true", () => {
    const field: ComponentDefinitionInput = {
      tag: "v-field",
      props: [
        { name: "disabled", type: "boolean" },
        { name: "required", type: "boolean" },
      ],
      template: '<input disabled="{{disabled}}" required="{{required}}">',
    };
    expect(expand([field], '<v-field disabled required="false"></v-field>').html).toContain(
      '<input disabled="">',
    );
    expect(expand([field], "<v-field required></v-field>").html).toContain('<input required="">');
  });

  it("omits empty src, aria-label and name bindings and keeps non-empty values", () => {
    const image: ComponentDefinitionInput = {
      tag: "v-image",
      props: [{ name: "value", type: "string" }],
      template: '<img src="{{value}}" aria-label="{{value}}" name="{{value}}">',
    };
    expect(expand([image], '<v-image value=""></v-image>').html).toContain("<img>");
    expect(expand([image], '<v-image value="avatar.png"></v-image>').html).toContain(
      '<img src="avatar.png" aria-label="avatar.png" name="avatar.png">',
    );
  });

  it("defaults field-id to the host vid for both label and input unless set explicitly", () => {
    const field: ComponentDefinitionInput = {
      tag: "v-field",
      props: [{ name: "field-id", type: "string" }],
      template: '<label for="{{field-id}}">Email</label><input id="{{field-id}}">',
    };
    expect(expand([field], '<v-field data-vid="a8f2k1m4"></v-field>').html).toContain(
      '<label for="field-a8f2k1m4">Email</label><input id="field-a8f2k1m4">',
    );
    expect(expand([field], "<v-field></v-field>").html).toContain("<label>Email</label><input>");
    expect(
      expand([field], '<v-field data-vid="a8f2k1m4" field-id="email"></v-field>').html,
    ).toContain('<label for="email">Email</label><input id="email">');
  });

  it("expands only the given instances when shallow", () => {
    const { components } = compileComponents([
      button,
      {
        tag: "v-card",
        props: [],
        slots: [{ name: "" }],
        template: '<div class="card"><v-button></v-button><slot></slot></div>',
      },
    ]);
    const { html } = expandHtml("<v-card><v-button>in</v-button></v-card>", components, {
      markers: false,
      shallow: true,
    });
    expect(html).toBe(
      '<v-card><div class="card"><v-button></v-button><v-button>in</v-button></div></v-card>',
    );
  });

  it("fills named and default slots and props", () => {
    const { html } = expand(
      [button],
      '<v-button size="lg" label="Go"><b slot="icon">!</b>tail <em>x</em></v-button>',
    );
    expect(html).toBe(
      '<v-button size="lg" label="Go"><button class="btn btn-lg" data-disabled="false"><b slot="icon">!</b><span>Go</span>tail <em>x</em></button></v-button>',
    );
  });

  it("uses fallback content and defaults when slots and attributes are missing", () => {
    const { html } = expand([button], "<v-button>\n  \n</v-button>");
    expect(html).toBe(
      '<v-button><button class="btn btn-md" data-disabled="false"><i>*</i><span>Send</span></button></v-button>',
    );
  });

  it("uses the declared slot default when the template slot is empty", () => {
    const { html } = expand(
      [
        {
          tag: "v-tag",
          slots: [{ name: "", default: "<em>none</em>" }],
          template: "<p><slot></slot></p>",
        },
      ],
      "<v-tag></v-tag>",
    );
    expect(html).toBe("<v-tag><p><em>none</em></p></v-tag>");
  });

  it("drops children whose slot name the template does not have", () => {
    const { html } = expand([button], '<v-button><b slot="nope">x</b></v-button>');
    expect(html).not.toContain("nope");
  });

  it("escapes prop values: no markup or attribute injection", () => {
    const { html } = expand(
      [button],
      `<v-button label="&lt;img src=x onerror=alert(1)&gt;" size='md" onclick="x'></v-button>`,
    );
    expect(html).toContain("<span>&lt;img src=x onerror=alert(1)&gt;</span>");
    expect(html).toContain('class="btn btn-md"');
    expect(html.slice(html.indexOf("<button"))).not.toContain("<img");
  });

  it("sanitizes URL and style attributes built from props", () => {
    const link: ComponentDefinitionInput = {
      tag: "v-link",
      props: [
        { name: "href", type: "string" },
        { name: "color", type: "string" },
      ],
      template: '<a href="{{href}}" style="color: {{color}}">x</a>',
    };
    const { components } = compileComponents([link]);
    const unsafe = expandHtml(
      '<v-link href=" java\tscript:alert(1)" color="red; background: url(https://x)"></v-link>',
      components,
      { markers: false },
    );
    expect(unsafe.html).toBe(
      '<v-link href=" java\tscript:alert(1)" color="red; background: url(https://x)"><a style="color: ">x</a></v-link>',
    );
    expect(unsafe.diagnostics.map((d) => d.code).sort()).toEqual([
      "unsafe_style_value",
      "unsafe_url",
    ]);
    const safe = expandHtml('<v-link href="asset://a" color="var(--c)"></v-link>', components, {
      markers: false,
      resolveUrl: (url) => url.replace("asset://", "https://cdn.test/"),
    });
    expect(safe.html).toContain('<a href="https://cdn.test/a" style="color: var(--c)">');
  });

  it("removes scripts, event handlers and reserved attributes from templates", () => {
    const { components, diagnostics } = compileComponents([
      {
        tag: "v-bad",
        template:
          '<div onclick="x()" data-virta-part="z" href="javascript:x"><script>alert(1)</script><a href="javascript:x">a</a></div>',
      },
    ]);
    expect(diagnostics.map((d) => d.code)).toEqual([
      "removed_attribute",
      "removed_attribute",
      "unsafe_url",
      "removed_script",
      "unsafe_url",
    ]);
    expect(expandHtml("<v-bad></v-bad>", components, { markers: false }).html).toBe(
      "<v-bad><div><a>a</a></div></v-bad>",
    );
  });

  it("keeps placeholders literal in raw text elements", () => {
    const { html } = expand(
      [
        {
          tag: "v-raw",
          props: [{ name: "c", type: "string" }],
          template: "<style>.a{color:{{c}}}</style>",
        },
      ],
      '<v-raw c="red}</style><script>x</script>"></v-raw>',
    );
    expect(html).toContain("<style>.a{color:{{c}}}</style>");
  });

  it("reports unknown placeholders and renders them empty", () => {
    const { components, diagnostics } = compileComponents([
      { tag: "v-x", template: "<p>a{{nope}}b</p>" },
    ]);
    expect(diagnostics.map((d) => d.code)).toEqual(["unknown_prop"]);
    expect(expandHtml("<v-x></v-x>", components, { markers: false }).html).toBe(
      "<v-x><p>ab</p></v-x>",
    );
  });

  it("marks internal elements and derives their vids from the host vid", () => {
    const card: ComponentDefinitionInput = {
      tag: "v-card",
      slots: [{ name: "" }],
      template: '<div data-vid="t0000001"><h2 data-vid="t0000002">T</h2><slot></slot></div><hr>',
    };
    const { html } = expand(
      [card],
      '<v-card data-vid="a8f2k1m4"><p data-vid="p0000001">x</p></v-card>',
      true,
    );
    const outer = deriveVid("a8f2k1m4", "t0000001");
    const title = deriveVid("a8f2k1m4", "t0000002");
    expect(html).toBe(
      `<v-card data-vid="a8f2k1m4"><div data-vid="${outer}" data-virta-part="t0000001"><h2 data-vid="${title}" data-virta-part="t0000002">T</h2><p data-vid="p0000001">x</p></div><hr data-virta-part=""></v-card>`,
    );
  });

  it("derives stable, valid and distinct vids", () => {
    expect(deriveVid("a8f2k1m4", "t0000001")).toMatch(/^[0-9a-z]{8}$/);
    expect(deriveVid("a8f2k1m4", "t0000001")).toBe(deriveVid("a8f2k1m4", "t0000001"));
    expect(deriveVid("a8f2k1m4", "t0000001")).not.toBe(deriveVid("b8f2k1m4", "t0000001"));
    expect(deriveVid("a8f2k1m4", "t0000001")).not.toBe(deriveVid("a8f2k1m4", "t0000002"));
    // Fixed value: the derivation is part of the document model and must never change.
    expect(deriveVid("a8f2k1m4", "t0000001")).toBe("y8zbtowm");
  });

  it("expands nested components, chaining derived vids", () => {
    const icon: ComponentDefinitionInput = {
      tag: "v-icon",
      props: [{ name: "name", type: "string" }],
      template: '<i data-vid="i0000001">{{name}}</i>',
    };
    const chip: ComponentDefinitionInput = {
      tag: "v-chip",
      slots: [{ name: "" }],
      template: '<span><v-icon data-vid="c0000001" name="dot"></v-icon><slot></slot></span>',
    };
    const { html, usedTags } = expand(
      [icon, chip],
      '<v-chip data-vid="h0000001"><v-icon name="page" data-vid="h0000002"></v-icon></v-chip>',
    );
    const nestedHost = deriveVid("h0000001", "c0000001");
    expect(html).toBe(
      `<v-chip data-vid="h0000001"><span><v-icon name="dot" data-vid="${nestedHost}"><i data-vid="${deriveVid(nestedHost, "i0000001")}">dot</i></v-icon><v-icon name="page" data-vid="h0000002"><i data-vid="${deriveVid("h0000002", "i0000001")}">page</i></v-icon></span></v-chip>`,
    );
    expect(usedTags).toEqual(["v-chip", "v-icon"]);
  });

  it("detects cycles through templates and leaves the instance unexpanded", () => {
    const { components } = compileComponents([
      { tag: "v-a", template: "<v-b></v-b>" },
      { tag: "v-b", template: "<div><v-a></v-a></div>" },
    ]);
    const { html, diagnostics } = expandHtml("<v-a></v-a>", components, { markers: false });
    expect(html).toBe("<v-a><v-b><div><v-a></v-a></div></v-b></v-a>");
    expect(diagnostics).toEqual([
      { code: "cycle", tag: "v-a", message: "Component cycle: v-a > v-b > v-a" },
    ]);
  });

  it("allows the same component nested through page slots", () => {
    const { html, diagnostics } = expand(
      [{ tag: "v-box", slots: [{ name: "" }], template: "<div><slot></slot></div>" }],
      "<v-box><v-box>x</v-box></v-box>",
    );
    expect(diagnostics).toEqual([]);
    expect(html).toBe("<v-box><div><v-box><div>x</div></v-box></div></v-box>");
  });

  it("bounds nesting depth and the node budget", () => {
    const chain: ComponentDefinitionInput[] = [];
    for (let i = 0; i <= LIMITS.maxDepth + 1; i++) {
      chain.push({ tag: `v-n${i}`, template: `<v-n${i + 1}></v-n${i + 1}>` });
    }
    const deep = expandHtml("<v-n0></v-n0>", compileComponents(chain).components);
    expect(deep.diagnostics.map((d) => d.code)).toEqual(["max_depth"]);

    // Each level multiplies by 10: exponential growth stops at the budget.
    const wide: ComponentDefinitionInput[] = [{ tag: "v-w6", template: "<b>x</b>" }];
    for (let i = 0; i < 6; i++) {
      wide.push({ tag: `v-w${i}`, template: `<v-w${i + 1}></v-w${i + 1}>`.repeat(10) });
    }
    const big = expandHtml("<v-w0></v-w0>", compileComponents(wide).components);
    expect(big.diagnostics.length).toBeGreaterThan(0);
    expect(new Set(big.diagnostics.map((d) => d.code))).toEqual(new Set(["budget_exceeded"]));
    expect(big.html.length).toBeLessThan(LIMITS.maxExpandedNodes * 40);
  });

  it("rejects templates over the node limit", () => {
    const { components, diagnostics } = compileComponents([
      { tag: "v-huge", template: "<b></b>".repeat(LIMITS.maxTemplateNodes + 1) },
    ]);
    expect(components.size).toBe(0);
    expect(diagnostics.map((d) => d.code)).toEqual(["template_too_large"]);
  });

  it("does not expand inside page <template> content", () => {
    const { html } = expand([button], "<template><v-button></v-button></template>");
    expect(html).toBe("<template><v-button></v-button></template>");
  });

  it("renders SVG and template elements from component templates", () => {
    const { html } = expand(
      [
        {
          tag: "v-svg",
          props: [{ name: "href", type: "string" }],
          template:
            '<svg viewBox="0 0 1 1"><use xlink:href="{{href}}"></use></svg><template><b>{{href}}</b></template>',
        },
      ],
      '<v-svg href="#i"></v-svg>',
    );
    expect(html).toBe(
      '<v-svg href="#i"><svg viewBox="0 0 1 1"><use xlink:href="#i"></use></svg><template><b>#i</b></template></v-svg>',
    );
  });

  it("is deterministic", () => {
    const source = '<v-button data-vid="a8f2k1m4" size="sm"><b slot="icon">!</b>x</v-button>';
    expect(expand([button], source, true).html).toBe(expand([button], source, true).html);
  });
});

describe("compileComponents", () => {
  it("rejects invalid definitions and duplicate tags", () => {
    const { components, diagnostics } = compileComponents([
      { tag: "nohyphen", template: "" },
      { tag: "v-ok", props: [{ name: "onclick", type: "string" }], template: "" },
      {
        tag: "v-ok",
        props: [{ name: "x", type: "string" }],
        variants: [{ name: "x", values: ["a"] }],
        template: "",
      },
      { tag: "v-ok", template: "" },
      { tag: "v-ok", template: "" },
    ]);
    expect([...components.keys()]).toEqual(["v-ok"]);
    expect(diagnostics.map((d) => d.code)).toEqual([
      "invalid_definition",
      "invalid_definition",
      "invalid_definition",
      "duplicate_tag",
    ]);
  });
});

describe("template and prop safety", () => {
  const codes = (diagnostics: readonly { code: string }[]) => diagnostics.map((d) => d.code);

  it("strips srcdoc entirely, literal or not", () => {
    const { components, diagnostics } = compileComponents([
      { tag: "v-frame", template: '<iframe srcdoc="<script>alert(1)</script>"></iframe>' },
    ]);
    expect(codes(diagnostics)).toEqual(["removed_attribute"]);
    expect(expandHtml("<v-frame></v-frame>", components, { markers: false }).html).toBe(
      "<v-frame><iframe></iframe></v-frame>",
    );
  });

  it("validates the final URL after unknown placeholders are removed", () => {
    const { components, diagnostics } = compileComponents([
      { tag: "v-sneak", template: '<a href="java{{nope}}script:alert(1)">a</a>' },
    ]);
    expect(codes(diagnostics)).toEqual(["unknown_prop", "unsafe_url"]);
    expect(expandHtml("<v-sneak></v-sneak>", components, { markers: false }).html).toBe(
      "<v-sneak><a>a</a></v-sneak>",
    );
  });

  it.each([
    ["href", "<a {attr}>x</a>"],
    ["src", "<img {attr}>"],
    ["action", "<form {attr}></form>"],
    ["formaction", "<button {attr}></button>"],
    ["poster", "<video {attr}></video>"],
    ["background", "<table {attr}></table>"],
    ["data", "<object {attr}></object>"],
    ["ping", "<a {attr}>x</a>"],
    ["srcset", "<img {attr}>"],
    ["xlink:href", "<svg><use {attr}></use></svg>"],
  ])("applies the URL policy to %s, static and from props", (attribute, shape) => {
    const unsafe = "javascript:alert(1)";
    const staticDefinition = {
      tag: "v-static",
      template: shape.replace("{attr}", `${attribute}="${unsafe}"`),
    };
    const dynamicDefinition = {
      tag: "v-dynamic",
      props: [{ name: "u", type: "string" as const }],
      template: shape.replace("{attr}", `${attribute}="{{u}}"`),
    };
    const { components, diagnostics } = compileComponents([staticDefinition, dynamicDefinition]);
    expect(codes(diagnostics)).toEqual(["unsafe_url"]);
    const result = expandHtml(
      `<v-static></v-static><v-dynamic u="${unsafe}"></v-dynamic>`,
      components,
    );
    // Only the host's own attribute may still hold the value.
    expect(result.html.replace(` u="${unsafe}"`, "")).not.toContain("javascript");
    expect(codes(result.diagnostics)).toEqual(["unsafe_url"]);
  });

  it("removes meta refresh, base and SVG animations of URL attributes", () => {
    const { components, diagnostics } = compileComponents([
      {
        tag: "v-sinks",
        props: [{ name: "a", type: "string" }],
        template:
          '<meta http-equiv="refresh" content="0;url=javascript:alert(1)"><meta name="x" content="y"><base href="https://evil.test/">' +
          '<svg><a><set attributeName="href" to="javascript:alert(1)"></set><animate attributeName="xlink:href" values="javascript:alert(1)"></animate><animate attributeName="{{a}}" to="x"></animate><animate attributeName="opacity" to="0"></animate><text>t</text></a></svg>',
      },
    ]);
    expect(codes(diagnostics)).toEqual([
      "removed_element",
      "removed_element",
      "removed_element",
      "removed_element",
      "removed_element",
    ]);
    expect(expandHtml("<v-sinks></v-sinks>", components, { markers: false }).html).toBe(
      '<v-sinks><meta name="x" content="y"><svg><a><animate attributeName="opacity" to="0"></animate><text>t</text></a></svg></v-sinks>',
    );
  });

  it("checks the whole style attribute after substitution", () => {
    const { components } = compileComponents([
      {
        tag: "v-style",
        props: [
          { name: "a", type: "string" },
          { name: "b", type: "string" },
        ],
        template:
          '<p style="background: u{{a}}l({{b}})">1</p><p style="background: \\75 rl({{b}})">2</p><p style="color: {{a}}">3</p>',
      },
    ]);
    const { html, diagnostics } = expandHtml(
      '<v-style a="r" b="https://x.test/i.png"></v-style>',
      components,
      {
        markers: false,
      },
    );
    expect(html).toBe(
      '<v-style a="r" b="https://x.test/i.png"><p>1</p><p>2</p><p style="color: r">3</p></v-style>',
    );
    expect(codes(diagnostics)).toEqual(["unsafe_style_value", "unsafe_style_value"]);
  });

  it("keeps placeholders literal in SVG <style>", () => {
    const { html } = expand(
      [
        {
          tag: "v-svgstyle",
          props: [{ name: "c", type: "string" }],
          template: "<svg><style>.a{fill:{{c}}}</style></svg>",
        },
      ],
      '<v-svgstyle c="red}"></v-svgstyle>',
    );
    expect(html).toContain("<style>.a{fill:{{c}}}</style>");
  });
});

describe("expansion limits", () => {
  it("serializes 16 nested components of 240 nested elements each", () => {
    const definitions: ComponentDefinitionInput[] = [];
    for (let i = 0; i < 16; i++) {
      const inner = i === 15 ? "deepest" : `<v-deep${i + 1}></v-deep${i + 1}>`;
      definitions.push({
        tag: `v-deep${i}`,
        template: `${"<div>".repeat(240)}${inner}${"</div>".repeat(240)}`,
      });
    }
    const { html, diagnostics } = expand(definitions, "<v-deep0></v-deep0>");
    expect(diagnostics).toEqual([]);
    expect(html).toContain(`${"<div>".repeat(240)}deepest${"</div>".repeat(240)}</v-deep15>`);
    expect(html.match(/<div>/g)).toHaveLength(16 * 240);
  });

  it("charges substituted text against the byte budget", () => {
    const { components } = compileComponents([
      {
        tag: "v-amp",
        props: [{ name: "v", type: "string" }],
        template: "<b>{{v}}</b>".repeat(1000),
      },
    ]);
    const value = "x".repeat(LIMITS.maxPropValueLength);
    const { html, diagnostics } = expandHtml(`<v-amp v="${value}"></v-amp>`, components);
    expect(diagnostics.map((d) => d.code)).toEqual(["budget_exceeded"]);
    expect(html.length).toBeLessThan(2 * value.length);
  });

  it("caps the output of one expandHtml call", () => {
    const { components } = compileComponents([
      {
        tag: "v-big",
        props: [{ name: "v", type: "string" }],
        template: "<b>{{v}}</b>".repeat(256),
      },
    ]);
    const value = "x".repeat(LIMITS.maxPropValueLength);
    const roots = `<v-big v="${value}"></v-big>`.repeat(9);
    const { html, diagnostics } = expandHtml(roots, components);
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(new Set(diagnostics.map((d) => d.code))).toEqual(new Set(["budget_exceeded"]));
    expect(html.length).toBeLessThan(LIMITS.maxOutputLength + roots.length + 1024 * 1024);
  });

  it("charges generated markup, so markup-only templates stop at the output cap", () => {
    const { components } = compileComponents([
      { tag: "v-markup", template: '<div data-vid="t0000001"></div>'.repeat(100) },
    ]);
    const instance = '<v-markup data-vid="h0000001"></v-markup>';
    // Uncharged, 6000 instances would emit about 34 MiB of markup.
    const source = instance.repeat(6000);
    const { html, diagnostics } = expandHtml(source, components);
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(new Set(diagnostics.map((d) => d.code))).toEqual(new Set(["budget_exceeded"]));
    expect(html.length).toBeLessThanOrEqual(LIMITS.maxOutputLength + source.length);
  });

  it("does not report a cycle for page-nested wrappers forwarding their slot", () => {
    const { html, diagnostics } = expand(
      [
        { tag: "v-wrap", slots: [{ name: "" }], template: "<v-inner><slot></slot></v-inner>" },
        { tag: "v-inner", slots: [{ name: "" }], template: "<div><slot></slot></div>" },
      ],
      "<v-wrap><v-wrap>x</v-wrap></v-wrap>",
    );
    expect(diagnostics).toEqual([]);
    expect(html).toBe(
      "<v-wrap><v-inner><div><v-wrap><v-inner><div>x</div></v-inner></v-wrap></div></v-inner></v-wrap>",
    );
  });
});
