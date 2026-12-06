import { parseFragment } from "parse5";
import { describe, expect, it } from "vitest";
import { composeFrameDocument } from "./compose";
import {
  MAX_NAME_LENGTH,
  renderTemplate,
  renderTemplateReport,
  TEMPLATE_LIMITS,
  templateKeys,
} from "./template";
import type { PageSource } from "@virta/schema";

describe("renderTemplate · interpolation", () => {
  it("replaces keys, with or without spaces, and dotted paths", () => {
    expect(
      renderTemplate("<p>Hi {{name}}, {{ user.city }}!</p>", {
        name: "Ada",
        user: { city: "Turin" },
      }),
    ).toBe("<p>Hi Ada, Turin!</p>");
  });

  it("also reads dotted names written as flat keys", () => {
    expect(renderTemplate("{{order.id}}", { "order.id": "4821" })).toBe("4821");
  });

  it("renders numbers and booleans as text", () => {
    expect(renderTemplate("{{count}} {{ok}}", { count: 3, ok: false })).toBe("3 false");
  });

  it("renders missing keys, null, objects and arrays empty", () => {
    expect(
      renderTemplate("[{{missing}}][{{a.b.c}}][{{none}}][{{obj}}][{{list}}]", {
        none: null,
        obj: { x: 1 },
        list: [1, 2],
      }),
    ).toBe("[][][][][]");
  });

  it("only reads own properties", () => {
    expect(renderTemplate("[{{constructor}}][{{toString}}][{{__proto__}}]", {})).toBe("[][][]");
  });

  it("leaves other Mustache tags and malformed tags as written", () => {
    const template = "{{{raw}}} {{&raw}} {{^none}}x{{/none}} {{! note }} {{>partial}} {{a b}} {{";
    expect(renderTemplate(template, { raw: "<b>", none: false })).toBe(template);
  });

  it("returns a template without placeholders unchanged", () => {
    const html = '<div data-vid="aaaaaaaa">plain</div>';
    expect(renderTemplate(html, { a: 1 })).toBe(html);
  });
});

describe("renderTemplate · sections", () => {
  it("renders a section once for a truthy value and skips it for a falsy one", () => {
    const template = "{{#vip}}<b>VIP</b>{{/vip}}{{#gone}}<i>x</i>{{/gone}}";
    expect(renderTemplate(template, { vip: true, gone: false })).toBe("<b>VIP</b>");
    expect(renderTemplate(template, { vip: "", gone: 0 })).toBe("");
    expect(renderTemplate(template, {})).toBe("");
  });

  it("repeats a section per array item with the item as context", () => {
    const template = "<ul>{{#items}}<li>{{name}} · {{currency}}</li>{{/items}}</ul>";
    expect(
      renderTemplate(template, {
        currency: "EUR",
        items: [{ name: "Tea" }, { name: "Cake", currency: "USD" }],
      }),
    ).toBe("<ul><li>Tea · EUR</li><li>Cake · USD</li></ul>");
    expect(renderTemplate(template, { items: [] })).toBe("<ul></ul>");
  });

  it("supports the current item and nested sections", () => {
    expect(renderTemplate("{{#tags}}[{{.}}]{{/tags}}", { tags: ["a", "b"] })).toBe("[a][b]");
    expect(
      renderTemplate("{{#order}}{{#lines}}{{qty}}x{{sku}} {{/lines}}{{total}}{{/order}}", {
        order: {
          total: 9,
          lines: [
            { qty: 1, sku: "A" },
            { qty: 2, sku: "B" },
          ],
        },
      }),
    ).toBe("1xA 2xB 9");
  });

  it("leaves unbalanced sections as written", () => {
    expect(renderTemplate("{{#open}}x {{name}}", { open: true, name: "Ada" })).toBe(
      "{{#open}}x Ada",
    );
    expect(renderTemplate("x{{/close}}", {})).toBe("x{{/close}}");
  });
});

describe("renderTemplate · escaping", () => {
  const attack = '<script>alert(1)</script><img src=x onerror="alert(2)">';

  it("escapes values in text and attributes", () => {
    expect(renderTemplate("<p>{{v}}</p>", { v: attack })).toBe(
      "<p>&lt;script&gt;alert(1)&lt;&#x2F;script&gt;&lt;img src&#x3D;x onerror&#x3D;&quot;alert(2)&quot;&gt;</p>",
    );
    expect(renderTemplate(`<a title="{{v}}" alt='{{v}}'>`, { v: `"' onclick=x` })).toBe(
      "<a title=\"&quot;&#39; onclick&#x3D;x\" alt='&quot;&#39; onclick&#x3D;x'>",
    );
  });

  it("escapes whitespace in unquoted attribute values", () => {
    const html = renderTemplate("<p class={{v}}>x</p>", { v: "a onclick=alert(1)" });
    const p = parseFragment(html).childNodes[0] as { attrs: { name: string; value: string }[] };
    expect(p.attrs).toEqual([{ name: "class", value: "a onclick=alert(1)" }]);
  });

  it("never builds markup out of a dataset", () => {
    const html = renderTemplate("<div title='{{v}}'>{{v}}</div><!-- {{v}} -->", { v: attack });
    const nodes = parseFragment(html).childNodes as { nodeName: string; childNodes?: unknown[] }[];
    expect(nodes.map((node) => node.nodeName)).toEqual(["div", "#comment"]);
    expect(nodes[0]!.childNodes).toHaveLength(1);
  });

  it("leaves values out of scripts, event handlers and srcdoc", () => {
    expect(renderTemplate("<script>var a = '{{v}}';</script>{{v}}", { v: "x" })).toBe(
      "<script>var a = '';</script>x",
    );
    expect(renderTemplate("<SCRIPT type=module>{{v}}</script >{{v}}", { v: "x" })).toBe(
      "<SCRIPT type=module></script >x",
    );
    expect(renderTemplate("<svg><script>{{v}}</script></svg>", { v: "alert(1)" })).toBe(
      "<svg><script></script></svg>",
    );
    expect(renderTemplate(`<b onclick="go('{{v}}')" ONMOUSEOVER={{v}}>`, { v: "x" })).toBe(
      `<b onclick="go('')" ONMOUSEOVER=>`,
    );
    expect(renderTemplate('<iframe srcdoc="{{v}}"></iframe>', { v: "<b>" })).toBe(
      '<iframe srcdoc=""></iframe>',
    );
  });

  it("escapes values inside other raw text elements", () => {
    expect(renderTemplate("<style>.a::after{content:'{{v}}'}</style>", { v: "</style>" })).toBe(
      "<style>.a::after{content:'\\3c /style\\3e '}</style>",
    );
    expect(renderTemplate("<textarea>{{v}}</textarea>", { v: "a<b" })).toBe(
      "<textarea>a&lt;b</textarea>",
    );
  });

  it("never builds tag or attribute names out of a dataset", () => {
    expect(renderTemplate("<{{t}}>x</{{t}}>", { t: "script" })).toBe("<>x</>");
    expect(renderTemplate("<div {{a}}>x</div>", { a: "onclick" })).toBe("<div >x</div>");
  });

  it("drops script URLs in URL attributes, keeping plain and image URLs", () => {
    const link = (v: string, template = '<a href="{{v}}">') => renderTemplate(template, { v });
    expect(link("javascript:alert(1)")).toBe('<a href="">');
    expect(link(" \tJava\nScript:alert(1)")).toBe('<a href="">');
    expect(link("vbscript:x")).toBe('<a href="">');
    expect(link("data:text/html,<script>alert(1)</script>")).toBe('<a href="">');
    expect(link("java", '<a href="{{v}}script:alert(1)">')).toBe('<a href="script:alert(1)">');
    expect(link("https://example.com/a?b=c")).toBe(
      '<a href="https:&#x2F;&#x2F;example.com&#x2F;a?b&#x3D;c">',
    );
    expect(link("data:image/png;base64,AAAA", '<img src="{{v}}">')).toBe(
      '<img src="data:image&#x2F;png;base64,AAAA">',
    );
    expect(link("javascript:alert(1)", '<p title="{{v}}">')).toBe(
      '<p title="javascript:alert(1)">',
    );
  });

  it("checks a URL attribute once all of its values are written", () => {
    const render = (template: string, data: Record<string, unknown>) =>
      renderTemplate(template, data);
    // Adjacent placeholders, quoted or not.
    expect(render("<a href={{a}}{{b}}>x</a>", { a: " ", b: "javascript:alert(1)" })).toBe(
      "<a href=>x</a>",
    );
    expect(render('<a href="{{a}}{{b}}">', { a: "java", b: "script:alert(1)" })).toBe(
      '<a href="">',
    );
    // A section spelling the scheme item by item.
    expect(
      render('<a href="{{#parts}}{{.}}{{/parts}}">', { parts: ["java", "script:", "alert(1)"] }),
    ).toBe('<a href="">');
    // References written by the author in the prefix are decoded first.
    expect(render('<a href="&#106;ava{{v}}">', { v: "script:alert(1)" })).toBe(
      '<a href="&#106;ava">',
    );
    expect(render('<a href="&#x6A;avascript&colon;{{v}}">', { v: "alert(1)" })).toBe(
      '<a href="&#x6A;avascript&colon;">',
    );
    expect(render('<a href="javascript&Tab;{{v}}">', { v: ":alert(1)" })).toBe(
      '<a href="javascript&Tab;">',
    );
    // Values that only start like a scheme stay.
    for (const v of ["j", "d", "v", "java", "data"]) {
      expect(render('<a href="{{v}}">', { v })).toBe(`<a href="${v}">`);
    }
    expect(render('<a href="{{a}}/{{b}}">', { a: "docs", b: "intro" })).toBe(
      '<a href="docs/intro">',
    );
    // Relative URLs: no scheme before the first `/`, `?` or `#`, whatever follows.
    expect(render('<a href="{{v}}">', { v: "/s?a=1&t=12:30" })).toBe(
      '<a href="&#x2F;s?a&#x3D;1&amp;t&#x3D;12:30">',
    );
    expect(render('<a href="{{v}}">', { v: "/login?a=1&next=https://x" })).toBe(
      '<a href="&#x2F;login?a&#x3D;1&amp;next&#x3D;https:&#x2F;&#x2F;x">',
    );
    expect(render('<a href="{{v}}">', { v: "search?q=javascript:alert(1)" })).toBe(
      '<a href="search?q&#x3D;javascript:alert(1)">',
    );
    expect(render('<a href="{{v}}">', { v: "#top:1" })).toBe('<a href="#top:1">');
    // A reference left undecoded before the colon still blocks the value.
    expect(render('<a href="java&unknown;script{{v}}">', { v: ":x" })).toBe(
      '<a href="java&unknown;script">',
    );
  });

  it("leaves values out of http-equiv meta content", () => {
    expect(
      renderTemplate('<meta http-equiv=refresh content="0;url={{v}}">', {
        v: "javascript:alert(1)",
      }),
    ).toBe('<meta http-equiv=refresh content="0;url=">');
    expect(
      renderTemplate('<meta content="0;url={{v}}" HTTP-EQUIV="refresh">', { v: "https://x" }),
    ).toBe('<meta content="0;url=" HTTP-EQUIV="refresh">');
    expect(renderTemplate('<meta name="description" content="{{v}}">', { v: "Shop" })).toBe(
      '<meta name="description" content="Shop">',
    );
  });

  it("keeps values inside one CSS value in style sheets and style attributes", () => {
    expect(renderTemplate("<style>a{color:{{v}}}</style>", { v: "red} body{x:url(y)" })).toBe(
      "<style>a{color:red\\7d  body\\7b x:url\\28 y\\29 }</style>",
    );
    expect(renderTemplate('<p style="color:{{v}}">', { v: "red;background:url(x)" })).toBe(
      '<p style="color:red\\3b background:url\\28 x\\29 ">',
    );
    expect(renderTemplate('<p style="width:{{v}}">', { v: "expression(alert(1))" })).toBe(
      '<p style="width:expression\\28 alert\\28 1\\29 \\29 ">',
    );
    expect(
      renderTemplate('<p style="color:{{v}};font:{{f}}">', { v: "#0a0", f: "12px Inter" }),
    ).toBe('<p style="color:#0a0;font:12px Inter">');
  });

  it("follows the script escape states of the HTML spec", () => {
    // `</script>` inside `<!--<script>` does not end the script.
    expect(renderTemplate("<script><!--<script></script>{{v}}</script>", { v: "alert(1)" })).toBe(
      "<script><!--<script></script></script>",
    );
    expect(renderTemplate("<script><!--<script></script>--></script>{{v}}", { v: "<b>" })).toBe(
      "<script><!--<script></script>--></script>&lt;b&gt;",
    );
    expect(renderTemplate("<script><!--</script>{{v}}", { v: "<b>" })).toBe(
      "<script><!--</script>&lt;b&gt;",
    );
  });
});

describe("renderTemplate · limits", () => {
  it("stops nested sections that would expand exponentially", () => {
    const template = `${"{{#a}}".repeat(6)}x${"{{/a}}".repeat(6)}`;
    const started = Date.now();
    const render = renderTemplateReport(template, { a: Array.from({ length: 100 }, () => 1) });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(render).toEqual({ html: template, limit: "iterations" });
  });

  it("stops past the maximum section depth", () => {
    const depth = TEMPLATE_LIMITS.depth + 1;
    const template = `${"{{#a}}".repeat(depth)}x${"{{/a}}".repeat(depth)}`;
    expect(renderTemplateReport(template, { a: true })).toEqual({ html: template, limit: "depth" });
    const within = `${"{{#a}}".repeat(depth - 1)}x${"{{/a}}".repeat(depth - 1)}`;
    expect(renderTemplateReport(within, { a: true })).toEqual({ html: "x", limit: null });
  });

  it("bounds the work of long dotted names inside large sections", () => {
    const items = Array.from({ length: 99_000 }, () => ({ a: 1 }));
    const long = Array.from({ length: 5000 }, () => "a").join(".");
    const atCap = Array.from({ length: MAX_NAME_LENGTH / 2 }, () => "a").join(".");
    expect(atCap.length).toBeLessThanOrEqual(MAX_NAME_LENGTH);
    let started = Date.now();
    // Past the maximum name length the placeholder is text, and the output cap stops it.
    const literal = renderTemplateReport(`{{#items}}{{${long}}}{{/items}}`, { items });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(literal.limit).toBe("output");
    started = Date.now();
    // Within it, every name segment counts against the iteration cap.
    const dotted = renderTemplateReport(`{{#items}}{{${atCap}}}{{/items}}`, { items });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(dotted.limit).toBe("iterations");
  });

  it("reuses the render of an unchanged template and dataset", () => {
    const data = { name: "Ada" };
    const first = renderTemplateReport("<p>{{name}}</p>", data);
    expect(renderTemplateReport("<p>{{name}}</p>", data)).toBe(first);
    expect(renderTemplateReport("<b>{{name}}</b>", data).html).toBe("<b>Ada</b>");
  });

  it("stops past the maximum output size", () => {
    const template = "{{#items}}{{v}}{{/items}}";
    const v = "x".repeat(1000);
    const render = renderTemplateReport(template, {
      items: Array.from({ length: 3000 }, () => ({ v })),
    });
    expect(render).toEqual({ html: template, limit: "output" });
    expect(renderTemplate(template, { items: [{ v: "a" }, { v: "b" }] })).toBe("ab");
  });
});

describe("templateKeys", () => {
  it("lists the top-level interpolation and section keys in order of first use", () => {
    expect(
      templateKeys("{{name}} {{#items}}{{title}} {{.}}{{/items}} {{name}} {{{raw}}} {{user.city}}"),
    ).toEqual(["name", "items", "user.city"]);
    expect(templateKeys("<p>none</p>")).toEqual([]);
  });
});

describe("composeFrameDocument · template pages", () => {
  const source: PageSource = {
    html: '<p data-vid="aaaaaaaa">Hi {{name}}</p>',
    css: "",
    js: "",
    managedCss: "",
  };
  const editor = {
    mode: "editor",
    source,
    renderOrigin: "https://render.example.com",
    runtimeVersion: "0123456789abcdef",
  } as const;

  it("resolves placeholders with the frame's dataset in editor mode", () => {
    const html = composeFrameDocument({ ...editor, dataset: { name: "<Ada>" } });
    expect(html).toContain('<p data-vid="aaaaaaaa">Hi &lt;Ada&gt;</p>');
  });

  it("leaves placeholders intact in editor mode without a dataset", () => {
    expect(composeFrameDocument(editor)).toContain("Hi {{name}}</p>");
  });

  it("leaves placeholders intact in export unless resolving with the dataset", () => {
    const exported = composeFrameDocument({ mode: "export", source, dataset: { name: "Ada" } });
    expect(exported).toContain("<p>Hi {{name}}</p>");
    expect(
      composeFrameDocument({
        mode: "export",
        source,
        dataset: { name: "Ada" },
        resolveDataset: true,
      }),
    ).toContain("<p>Hi Ada</p>");
  });
});
