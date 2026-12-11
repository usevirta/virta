import { parse } from "parse5";
import { SaxesParser } from "saxes";
import { describe, expect, it } from "vitest";
import { SVG_ATTRIBUTES, SVG_ELEMENTS, SvgRejectedError, sanitizeSvg } from "./svg-sanitize";
import type { DefaultTreeAdapterMap } from "parse5";

type HtmlNode = DefaultTreeAdapterMap["childNode"];
type HtmlElement = DefaultTreeAdapterMap["element"];

const SVG_NS = "http://www.w3.org/2000/svg";
const NS = 'xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"';
const svg = (body: string, rootAttributes = "") => `<svg ${NS}${rootAttributes}>${body}</svg>`;

const isXmlns = (name: string) => name === "xmlns" || name.startsWith("xmlns:");
const describeElement = (name: string, attributes: string[], children: string[]) =>
  `<${name}${attributes
    .sort()
    .map((a) => ` ${a}`)
    .join("")}>${children.join("")}</${name}>`;

/**
 * The tree an XML parser builds (an `image/svg+xml` response), nested, with every text node:
 * `<name a="1">"text"<child></child></name>`.
 */
function xmlTree(source: string): string {
  const stack: { name: string; attributes: string[]; children: string[] }[] = [];
  let result = "";
  const parser = new SaxesParser({ xmlns: true });
  parser.on("opentag", (tag) => {
    const attributes = Object.values(tag.attributes)
      .filter((a) => !isXmlns(a.name))
      .map((a) => `${a.name}=${JSON.stringify(a.value)}`);
    stack.push({ name: tag.local, attributes, children: [] });
  });
  const onText = (text: string) => stack.at(-1)?.children.push(JSON.stringify(text));
  parser.on("text", onText);
  parser.on("cdata", onText);
  parser.on("closetag", () => {
    const top = stack.pop();
    if (!top) return;
    const markup = describeElement(top.name, top.attributes, top.children);
    const parent = stack.at(-1);
    if (parent) parent.children.push(markup);
    else result = markup;
  });
  parser.write(source).close();
  return result;
}

/** The body of an HTML page holding `markup`, as an HTML parser builds it. */
function htmlBody(markup: string): HtmlElement {
  const document = parse(`<!DOCTYPE html><html><head></head><body>${markup}</body></html>`);
  const html = document.childNodes.find((n): n is HtmlElement => n.nodeName === "html");
  const body = html?.childNodes.find((n): n is HtmlElement => n.nodeName === "body");
  if (!body) throw new Error("no body");
  return body;
}

/** The same nested description of a tree built by the HTML parser. */
function htmlTree(node: HtmlNode): string {
  if (node.nodeName === "#text" && "value" in node) return JSON.stringify(node.value);
  if (!("tagName" in node)) return `<${node.nodeName}>`;
  const attributes = node.attrs
    .map((a) => ({ name: a.prefix ? `${a.prefix}:${a.name}` : a.name, value: a.value }))
    .filter((a) => !isXmlns(a.name))
    .map((a) => `${a.name}=${JSON.stringify(a.value)}`);
  return describeElement(node.tagName, attributes, node.childNodes.map(htmlTree));
}

/** Only allowlisted SVG elements and attributes, no comments, nothing in the HTML namespace. */
function expectInertHtml(node: HtmlNode) {
  expect(node.nodeName).not.toBe("#comment");
  if (!("tagName" in node)) return;
  expect(node.namespaceURI, node.tagName).toBe(SVG_NS);
  expect(SVG_ELEMENTS.has(node.tagName) && node.tagName !== "style", node.tagName).toBe(true);
  for (const a of node.attrs) {
    const name = a.prefix ? `${a.prefix}:${a.name}` : a.name;
    const allowed =
      SVG_ATTRIBUTES.has(name) || ["xlink:href", "xml:space", "xml:lang"].includes(name);
    expect(allowed || isXmlns(name), name).toBe(true);
  }
  node.childNodes.forEach(expectInertHtml);
}

/** The output is inert in both contexts, both parsers build the same tree, and it is stable. */
function check(source: string, limits?: Parameters<typeof sanitizeSvg>[1]) {
  const result = sanitizeSvg(source, limits);
  const body = htmlBody(result.svg);
  expect(body.childNodes).toHaveLength(1);
  const [icon] = body.childNodes;
  if (!icon) throw new Error("no icon");
  expectInertHtml(icon);
  expect(htmlTree(icon)).toBe(xmlTree(result.svg));
  const again = sanitizeSvg(result.svg);
  expect(again.removed).toEqual([]);
  expect(again.svg).toBe(result.svg);
  return result;
}

/** Declarations of the `style` attribute of the element with `id`. */
function styleOf(output: string, id: string): Record<string, string> {
  const match = new RegExp(`<[^>]* id="${id}"[^>]*>`).exec(output)?.[0] ?? "";
  const style = /style="([^"]*)"/.exec(match)?.[1] ?? "";
  return Object.fromEntries(
    style
      .split(";")
      .filter(Boolean)
      .map((d) => [d.slice(0, d.indexOf(":")), d.slice(d.indexOf(":") + 1)]),
  );
}

const MALICIOUS: [string, string, RegExp][] = [
  ["script", svg('<script>alert(1)</script><circle r="1"/>'), /script|alert/i],
  ["CDATA script", svg("<script><![CDATA[alert(1)]]></script>"), /script|alert/i],
  [
    "xhtml script",
    svg('<h:script xmlns:h="http://www.w3.org/1999/xhtml">alert(1)</h:script>'),
    /alert/,
  ],
  ["onload", svg('<rect width="1" onload="alert(1)"/>', ' onload="alert(2)"'), /onload|alert/i],
  ["ONCLICK upper case", svg('<rect ONCLICK="alert(1)"/>'), /alert/],
  ["javascript href", svg('<a href="javascript:alert(1)"><text>x</text></a>'), /javascript/i],
  ["obfuscated javascript", svg('<use xlink:href=" jav&#x09;ascript&#x3a;alert(1)"/>'), /ascript/i],
  ["external use", svg('<use href="https://evil.example/sprite.svg#icon"/>'), /evil/],
  ["external xlink image", svg('<image xlink:href="http://evil.example/x.png"/>'), /evil/],
  [
    "svg data image",
    svg('<image href="data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="/>'),
    /data:image\/svg/,
  ],
  [
    "foreignObject",
    svg('<foreignObject><div xmlns="http://www.w3.org/1999/xhtml">x</div></foreignObject>'),
    /foreignObject|div/i,
  ],
  ["iframe", svg('<iframe src="https://evil.example"/>'), /iframe|evil/],
  [
    "external feImage",
    svg('<filter id="f"><feImage href="https://evil.example/a.png"/></filter>'),
    /evil/,
  ],
  [
    "mathml",
    svg('<m:math xmlns:m="http://www.w3.org/1998/Math/MathML"><m:mtext>x</m:mtext></m:math>'),
    /math/,
  ],
  ["editor namespace", svg('<rect x:onload="alert(1)" xmlns:x="urn:x"/>'), /alert/],
  [
    "css import",
    svg('<style>@import url("https://evil.example/x.css"); rect { fill: red }</style><rect/>'),
    /import|evil/,
  ],
  [
    "css url",
    svg("<style>rect { fill: url(https://evil.example/p.svg#g) }</style><rect/>"),
    /evil/,
  ],
  [
    "css font-face",
    svg("<style>@font-face { font-family: x; src: url(https://evil.example/f.woff) }</style>"),
    /evil/,
  ],
  [
    "css image-set",
    svg('<style>rect { background: image-set("https://evil.example/a.png" 1x) }</style><rect/>'),
    /image-set|evil/,
  ],
  [
    "escaped url in a sheet",
    svg("<style>rect { fill: \\75rl(https://evil.example/a) }</style><rect/>"),
    /evil/,
  ],
  [
    "escaped image-set in a sheet",
    svg('<style>rect { background: \\69mage-set("https://evil.example/a" 1x) }</style><rect/>'),
    /evil/,
  ],
  [
    "escaped image in a sheet",
    svg('<style>rect { background: im\\61ge("https://evil.example/a") }</style><rect/>'),
    /evil/,
  ],
  [
    "escaped url in a style attribute",
    svg('<rect style="fill: u\\72l(https://evil.example/a)"/>'),
    /evil/,
  ],
  [
    "escaped image-set in a style attribute",
    svg(`<rect style="background: image\\-set('https://evil.example/a.png' 1x)"/>`),
    /evil/,
  ],
  [
    "escaped image in a style attribute",
    svg(`<rect style="background: \\69mage('https://evil.example/a.png')"/>`),
    /evil/,
  ],
  [
    "escaped property name",
    svg('<rect style="\\66ill: url(https://evil.example/a); f\\69ll: red"/>'),
    /evil|style/,
  ],
  [
    "escaped url in a presentation attribute",
    svg('<rect fill="u\\72l(https://evil.example/a)"/>'),
    /evil/,
  ],
  [
    "comment inside a css string",
    svg('<style>.a { fill: url("/*") } .b { fill: url("*/#x") }</style><rect class="a"/>'),
    /\/\*|style=/,
  ],
  [
    "comment inside a style attribute string",
    svg(`<rect style="fill: url('/*'); stroke: url('*/#x')"/>`),
    /\/\*|style=/,
  ],
  ["style attribute url", svg('<rect style="fill: url(http://evil.example/a)"/>'), /evil/],
  ["presentation url", svg('<rect fill="url(http://evil.example/a#g)"/>'), /evil/],
  [
    "xml-stylesheet",
    `<?xml-stylesheet href="https://evil.example/x.css"?>${svg("<rect/>")}`,
    /stylesheet|evil/,
  ],
  [
    "animate href",
    svg('<a href="#ok"><animate attributeName="href" to="javascript:alert(1)"/><text>x</text></a>'),
    /animate|javascript/,
  ],
  ["set handler", svg('<rect><set attributeName="onclick" to="alert(1)"/></rect>'), /alert/],
  [
    "animate to url",
    svg('<rect><animate attributeName="fill" to="url(https://evil.example/#g)"/></rect>'),
    /evil/,
  ],
  [
    "animate values url",
    svg('<rect><animate attributeName="stroke" values="red;url(https://evil.example/#g)"/></rect>'),
    /evil/,
  ],
  ["xml:base", svg('<g xml:base="https://evil.example/"><use href="#a"/></g>'), /evil/],
];

/** Payloads aimed at the HTML integration points (`desc`, `title`, `foreignObject`, `style`). */
const MUTATION: [string, string][] = [
  ["CDATA closing desc", svg("<desc><![CDATA[</desc><img src=x onerror=alert(1)>]]></desc>")],
  [
    "CDATA in title",
    svg("<title><![CDATA[<style></title><img src=x onerror=alert(1)></style>]]></title>"),
  ],
  ["escaped markup in desc", svg("<desc>&lt;img src=x onerror=alert(1)&gt;</desc>")],
  ["element in desc", svg('<desc><svg><style>x</style><image href="#a"/></svg></desc>')],
  ["comment closing desc", svg("<desc><!--</desc><img src=x onerror=alert(1)>--></desc>")],
  ["CDATA closing style", svg("<style><![CDATA[</style><img src=x onerror=alert(1)>]]></style>")],
  [
    "string closing style",
    svg(
      "<style>rect { font-family: '&lt;/style&gt;&lt;img src=x onerror=alert(1)&gt;' }</style><rect/>",
    ),
  ],
  [
    "foreignObject p style",
    svg(
      '<foreignObject><p xmlns="http://www.w3.org/1999/xhtml"><style><![CDATA[</style><img src=x onerror=alert(1)>]]></style></p></foreignObject>',
    ),
  ],
  [
    "breakout tag",
    svg('<p xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="alert(1)"/></p>'),
  ],
  [
    "font breakout",
    svg(
      '<font color="red"><img xmlns="http://www.w3.org/1999/xhtml" src="x" onerror="alert(1)"/></font>',
    ),
  ],
];

describe("sanitizeSvg", () => {
  it.each(MALICIOUS)("removes %s", (_label, source, forbidden) => {
    const { svg: clean, removed } = check(source);
    expect(clean).not.toMatch(forbidden);
    expect(removed.length).toBeGreaterThan(0);
  });

  it.each(MUTATION)("stays inert inlined into HTML: %s", (_label, source) => {
    check(source);
  });

  it("keeps benign drawings unchanged, nesting, attributes and text", () => {
    const benign = [
      svg(
        '<defs><linearGradient id="g" x1="0" x2="1"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000" stop-opacity=".5"/></linearGradient>' +
          '<clipPath id="c"><circle cx="5" cy="5" r="5"/></clipPath><symbol id="s" viewBox="0 0 10 10"><path d="M0 0L10 10"/></symbol>' +
          '<filter id="f"><feGaussianBlur in="SourceGraphic" stdDeviation="2" result="b"/><feOffset dx="1" dy="1"/></filter>' +
          '<filter id="tile"><feImage href="#s" result="i"/><feImage xlink:href="#g"/><feTile in="i"/></filter></defs>' +
          '<g id="image:layer" class="url(x) image" clip-path="url(#c)" opacity="0.8" transform="translate(1 2)" filter="url(#f)"><rect width="10" height="10" fill="url(#g)" stroke="rgb(1,2,3)" style="stroke:#333;stroke-width:2"/></g>' +
          '<use href="#s" x="2"/><use xlink:href="#s" y="2"/><text x="1" y="9" font-family="Inter, sans-serif">Hello &amp; welcome <tspan dy="1">5 &lt; 6</tspan> done</text>' +
          '<image width="1" height="1" href="data:image/png;base64,iVBORw0KGgo="/>' +
          '<rect width="1" height="1"><animate attributeName="fill" values="#f00;url(#g);none" dur="2s" fill="freeze"/><animate attributeName="opacity" values="0;0.5;1" keyTimes="0;0.5;1" dur="1s"/><set attributeName="stroke" to="url(#g)"/></rect>' +
          "<title>Logo</title><desc>A &lt;b&gt; tag</desc>",
        ' viewBox="0 0 24 24" width="24" height="24" fill="none" xml:space="preserve"',
      ),
      `<?xml version="1.0" encoding="UTF-8"?>\n${svg('<path fill-rule="evenodd" d="M1 1h2v2H1z"/>')}`,
    ];
    for (const source of benign) {
      const { svg: clean, removed } = check(source);
      expect(removed).toEqual([]);
      expect(xmlTree(clean)).toBe(xmlTree(source));
    }
  });

  it("drops editor metadata, comments and the doctype but keeps the drawing", () => {
    const { svg: clean } = check(
      `<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd"><!-- Generator: x -->` +
        svg(
          '<metadata><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"/></metadata><a href="#x"><rect width="2" height="2"/></a>',
          ' xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" inkscape:version="1.3"',
        ),
    );
    expect(xmlTree(clean)).toBe('<svg><rect height="2" width="2"></rect></svg>');
  });

  it("rejects what is not a well-formed SVG document", () => {
    for (const source of [
      "<svg",
      "<html><body/></html>",
      '<svg xmlns="http://www.w3.org/1999/xhtml"/>',
      "<svg/>",
      `<!DOCTYPE svg [<!ENTITY lol "lol">]>${svg("<text>&lol;</text>")}`,
      "not xml at all",
      "",
    ]) {
      expect(() => sanitizeSvg(source), source).toThrow(SvgRejectedError);
    }
  });

  it("enforces structural limits and caps the removal log", () => {
    const limits = { maxElements: 100, maxDepth: 10, maxAttributesPerElement: 5 };
    expect(() => sanitizeSvg(svg("<g/>".repeat(100)), limits)).toThrow(/elements/);
    expect(() => sanitizeSvg(svg("<g>".repeat(10) + "</g>".repeat(10)), limits)).toThrow(/deep/);
    expect(() => sanitizeSvg(svg('<rect a="1" b="1" c="1" d="1" e="1" f="1"/>'), limits)).toThrow(
      /attributes/,
    );
    expect(sanitizeSvg(svg("<g>".repeat(9) + "</g>".repeat(9)), limits).removed).toEqual([]);

    const noisy = sanitizeSvg(svg("<script/>".repeat(500)));
    expect(noisy.removed).toHaveLength(50);
    expect(noisy.removedCount).toBe(500);
  });

  it("rejects stylesheets whose matching would take too long", () => {
    const nested = "<g>".repeat(120) + "</g>".repeat(120);
    const selectors = Array.from({ length: 50 }, () => "rect g g g g g g g g g").join(",");
    expect(() => sanitizeSvg(svg(`<style>${selectors}{fill:red}</style>${nested}`))).toThrow(
      /too complex/,
    );
  });
});

describe("stylesheet localization", () => {
  it("moves an Illustrator export's class colours onto its elements and drops the sheet", () => {
    const { svg: clean, removed } = check(
      svg(
        "<defs><style>.cls-1{fill:#e30613;}.cls-2{fill:none;stroke:#1d1d1b;stroke-miterlimit:10;}</style></defs>" +
          '<path id="a" class="cls-1" d="M0 0h1v1z"/><path id="b" class="cls-2" d="M1 1h1"/><path id="c" class="cls-1 cls-2" d="M2 2h1"/>',
      ),
    );
    expect(removed).toEqual([]);
    expect(clean).not.toContain("<style");
    expect(styleOf(clean, "a")).toEqual({ fill: "#e30613" });
    expect(styleOf(clean, "b")).toEqual({
      fill: "none",
      stroke: "#1d1d1b",
      "stroke-miterlimit": "10",
    });
    // Same specificity: the later rule wins.
    expect(styleOf(clean, "c")).toMatchObject({ fill: "none", stroke: "#1d1d1b" });
  });

  it("follows the cascade: importance, inline style, specificity, source order", () => {
    const { svg: clean } = check(
      svg(
        "<style>rect{fill:red;stroke:blue;opacity:.1} .a{fill:green} #r{fill:yellow} .a{stroke:black!important} rect{stroke-width:3}</style>" +
          '<rect id="r" class="a" style="stroke:white;opacity:.5;stroke-width:1"/><rect id="s" class="a"/>',
      ),
    );
    expect(styleOf(clean, "r")).toEqual({
      fill: "yellow",
      stroke: "black",
      opacity: ".5",
      "stroke-width": "1",
    });
    expect(styleOf(clean, "s")).toEqual({
      fill: "green",
      stroke: "black",
      opacity: ".1",
      "stroke-width": "3",
    });
  });

  it("matches combinators and attribute selectors against the sanitized tree", () => {
    const { svg: clean } = check(
      svg(
        '<style>g > rect{fill:red} svg rect{stroke:blue} rect + circle{fill:green} rect ~ ellipse{fill:navy} [fill="none"]{stroke:gray} g circle{opacity:0}</style>' +
          '<g><rect id="r"/><circle id="c"/><ellipse id="e"/></g><circle id="d"/><path id="p" fill="none"/>',
      ),
    );
    expect(styleOf(clean, "r")).toEqual({ fill: "red", stroke: "blue" });
    expect(styleOf(clean, "c")).toEqual({ fill: "green", opacity: "0" });
    expect(styleOf(clean, "e")).toEqual({ fill: "navy" });
    expect(styleOf(clean, "d")).toEqual({});
    expect(styleOf(clean, "p")).toEqual({ stroke: "gray" });
  });

  it("drops rules that cannot be localized and honours media", () => {
    const { svg: clean, removed } = check(
      svg(
        "<style>rect:hover{fill:red} rect::before{fill:red} @media (prefers-color-scheme: dark){rect{fill:white}} @media screen{rect{stroke:red}}" +
          " @keyframes spin{to{opacity:0}} @supports (fill:red){rect{fill:red}} rect{animation:spin 1s}</style>" +
          '<style media="print">rect{opacity:0}</style><style media="all">rect{stroke-width:2}</style>' +
          '<style media="screen and (min-width: 10px)">rect{opacity:.5}</style><style type="text/xsl">rect{opacity:.2}</style>' +
          '<rect id="r"/>',
      ),
    );
    expect(styleOf(clean, "r")).toEqual({
      stroke: "red",
      "stroke-width": "2",
      animation: "spin 1s",
    });
    expect(removed).toEqual(
      expect.arrayContaining(["css @keyframes", "css @supports", "stylesheet not for screen"]),
    );
  });

  it("restyles only the icon when inlined next to a host drawing", () => {
    const icon = sanitizeSvg(
      svg(
        '<style>path{fill:red} .cls-1{stroke:blue} svg{display:none}</style><path class="cls-1" d="M0 0h1"/>',
      ),
    ).svg;
    const host = '<svg id="host"><path class="cls-1" d="M0 0h2"/></svg>';
    const body = htmlBody(`${host}${icon}`);
    const elements: HtmlElement[] = [];
    const walk = (node: HtmlNode) => {
      if (!("tagName" in node)) return;
      elements.push(node);
      node.childNodes.forEach(walk);
    };
    body.childNodes.forEach(walk);
    // Nothing global is left: no stylesheet anywhere on the page.
    expect(elements.map((e) => e.tagName)).toEqual(["svg", "path", "svg", "path"]);
    const styles = elements.map((e) => e.attrs.find((a) => a.name === "style")?.value);
    expect(styles).toEqual([undefined, undefined, "display:none", "fill:red;stroke:blue"]);
  });
});
