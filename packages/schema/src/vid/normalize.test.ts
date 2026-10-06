import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { applyEdits } from "./edits";
import { isValidVid, normalizeVids } from "./normalize";
import { collectVidElements } from "./parse";

function counter(): () => string {
  let n = 0;
  return () => `n${(++n).toString(36).padStart(7, "0")}`;
}

function normalize(html: string, previous?: string) {
  return normalizeVids(html, previous, { generateVid: counter() });
}

function vidsOf(html: string): string[] {
  return collectVidElements(html).map((element) => element.attribute?.value ?? "");
}

describe("normalizeVids", () => {
  it.each([
    ["adds a vid to an element without one", "<div>x</div>", '<div data-vid="n0000001">x</div>'],
    [
      "adds vids to nested and void elements",
      "<section><p>a<br/>b</p><img src=x></section>",
      '<section data-vid="n0000001"><p data-vid="n0000002">a<br data-vid="n0000003"/>b</p><img data-vid="n0000004" src=x></section>',
    ],
    ["keeps a valid vid", '<p data-vid="abcd1234">x</p>', '<p data-vid="abcd1234">x</p>'],
    [
      "replaces an uppercase vid value only",
      "<p class=a data-vid='ABCD1234'>x</p>",
      "<p class=a data-vid='n0000001'>x</p>",
    ],
    [
      "replaces a too short vid value only",
      '<p data-vid="abc">x</p>',
      '<p data-vid="n0000001">x</p>',
    ],
    ["fills an empty vid value", '<p data-vid="">x</p>', '<p data-vid="n0000001">x</p>'],
    ["replaces an unquoted invalid value", "<p data-vid=x-y>x</p>", "<p data-vid=n0000001>x</p>"],
    ["adds a value to a bare attribute", "<p data-vid>x</p>", '<p data-vid="n0000001">x</p>'],
    [
      "handles foreign content",
      "<svg viewBox='0 0 1 1'><path d='M0'/></svg>",
      `<svg data-vid="n0000001" viewBox='0 0 1 1'><path data-vid="n0000002" d='M0'/></svg>`,
    ],
    [
      "skips non-visual elements and template contents",
      "<style>p{}</style><script>let a = '<p>';</script><template><p>t</p></template><noscript><p>n</p></noscript><link rel=x><p>v</p>",
      "<style>p{}</style><script>let a = '<p>';</script><template><p>t</p></template><noscript><p>n</p></noscript><link rel=x><p data-vid=\"n0000001\">v</p>",
    ],
    [
      "does not point edits at an implied tbody",
      "<table><tr><td>x</td></tr></table>",
      '<table data-vid="n0000001"><tr data-vid="n0000002"><td data-vid="n0000003">x</td></tr></table>',
    ],
    [
      "ignores html and body tags in the fragment",
      "<html><body class=a><main>x</main></body></html>",
      '<html><body class=a><main data-vid="n0000001">x</main></body></html>',
    ],
    [
      "annotates a formatting element cloned by the parser once",
      "<b><p>x</b>y</p>",
      '<b data-vid="n0000001"><p data-vid="n0000002">x</b>y</p>',
    ],
    [
      "keeps CRLF offsets aligned",
      "<div\r\n class=a>\r\n<p>x</p></div>",
      '<div data-vid="n0000001"\r\n class=a>\r\n<p data-vid="n0000002">x</p></div>',
    ],
    [
      "first in document order keeps a duplicate without previous",
      '<i data-vid="aaaaaaaa"></i><i data-vid="aaaaaaaa"></i>',
      '<i data-vid="aaaaaaaa"></i><i data-vid="n0000001"></i>',
    ],
  ])("%s", (_name, input, expected) => {
    const result = normalize(input);
    expect(result.html).toBe(expected);
    expect(applyEdits(input, result.edits)).toBe(result.html);
  });

  it("emits only attribute-sized edits", () => {
    const input = '<div class="a">x</div><p data-vid="bad">y</p>';
    expect(normalize(input).edits).toEqual([
      { index: 4, deleteCount: 0, insert: ' data-vid="n0000001"' },
      { index: 35, deleteCount: 3, insert: "n0000002" },
    ]);
  });

  it("preserves vids when markup is reformatted or elements move", () => {
    const first = normalize("<ul><li>a</li><li>b</li></ul><p>c</p>").html;
    const [ul, a, b, p] = vidsOf(first);
    const moved = `<p data-vid="${p}">c</p>\n<ul   data-vid="${ul}" >\n  <li data-vid="${b}">b</li>\n  <li data-vid="${a}">a</li>\n</ul>`;
    const result = normalize(moved, first);
    expect(result.edits).toEqual([]);
    expect(result.html).toBe(moved);
  });

  it("keeps the vid on the original when a copy is pasted before it", () => {
    const previous =
      '<main data-vid="mmmmmmmm"><p data-vid="pppppppp">x</p><div data-vid="aaaaaaaa"><b data-vid="bbbbbbbb">y</b></div></main>';
    const copy = '<div data-vid="aaaaaaaa"><b data-vid="bbbbbbbb">y</b></div>';
    const current = previous.replace("<p", `${copy}<p`);
    expect(normalize(current, previous).html).toBe(
      '<main data-vid="mmmmmmmm"><div data-vid="n0000001"><b data-vid="n0000002">y</b></div><p data-vid="pppppppp">x</p><div data-vid="aaaaaaaa"><b data-vid="bbbbbbbb">y</b></div></main>',
    );
  });

  it("keeps the vid on the original when a copy is pasted after it", () => {
    const previous = '<div data-vid="aaaaaaaa">y</div><footer data-vid="ffffffff"></footer>';
    const current =
      '<div data-vid="aaaaaaaa">y</div><div data-vid="aaaaaaaa">y</div><footer data-vid="ffffffff"></footer>';
    expect(normalize(current, previous).html).toBe(
      '<div data-vid="aaaaaaaa">y</div><div data-vid="n0000001">y</div><footer data-vid="ffffffff"></footer>',
    );
  });

  it("falls back to structure when the whole text was rewritten", () => {
    const previous =
      '<nav data-vid="nnnnnnnn"><a data-vid="aaaaaaaa">x</a></nav><aside data-vid="ssssssss"></aside>';
    const current =
      '<aside data-vid="ssssssss">\n  <a data-vid="aaaaaaaa">copy</a>\n</aside>\n<nav data-vid="nnnnnnnn">\n  <a data-vid="aaaaaaaa">x</a>\n</nav>';
    const out = normalize(current, previous).html;
    expect(out).toContain('<nav data-vid="nnnnnnnn">\n  <a data-vid="aaaaaaaa">x</a>');
    expect(out).toContain('<a data-vid="n0000001">copy</a>');
  });

  it("never reuses a vid from the current or previous version", () => {
    const fixed = ["n0000001", "n0000002", "n0000003"];
    let i = 0;
    const result = normalizeVids(
      '<p data-vid="n0000001"></p><p></p>',
      '<p data-vid="n0000002"></p>',
      {
        generateVid: () => fixed[i++]!,
      },
    );
    expect(result.html).toBe('<p data-vid="n0000001"></p><p data-vid="n0000003"></p>');
  });

  it("rejects a generator that returns invalid vids", () => {
    expect(() => normalizeVids("<p></p>", undefined, { generateVid: () => "BAD" })).toThrow();
  });

  it("uses newVid by default", () => {
    const [vid] = vidsOf(normalizeVids("<p></p>").html);
    expect(isValidVid(vid!)).toBe(true);
  });

  it.each([
    "<div><p>unclosed",
    "<p><div></p></div>",
    "<table><div>x</div><tr><td><table>",
    "<a href='x'><a>nested</a>",
    "<div class='unterminated",
    "<<<>>>&&&</></div>",
    "<select><option><div>x</select>",
    "<svg><foreignObject><p><math><mi>x</svg>",
    "<!-- open comment <p>",
    "",
    "\u0000<p \u0000=1>",
  ])("does not throw on malformed markup %j and is idempotent", (input) => {
    const once = normalize(input);
    expect(applyEdits(input, once.edits)).toBe(once.html);
    const twice = normalize(once.html, once.html);
    expect(twice.edits).toEqual([]);
  });
});

const TAGS = [
  "div",
  "p",
  "span",
  "b",
  "i",
  "a",
  "table",
  "tr",
  "td",
  "ul",
  "li",
  "svg",
  "path",
  "br",
  "img",
  "template",
  "select",
  "option",
  "textarea",
  "script",
];
const VIDS = ["aaaaaaaa", "bbbbbbbb", "cccccccc", "ABCDEFGH", "short", ""];

const token = fc.oneof(
  fc
    .record({
      tag: fc.constantFrom(...TAGS),
      vid: fc.option(fc.constantFrom(...VIDS)),
      close: fc.boolean(),
    })
    .map(
      ({ tag, vid, close }) =>
        `<${tag}${vid === null ? "" : ` data-vid="${vid}"`}${close ? "/" : ""}>`,
    ),
  fc.constantFrom(...TAGS).map((tag) => `</${tag}>`),
  fc.constantFrom("text", " ", "\n", "<", ">", "&amp;", "<!--", "-->", '"', "'", "\r\n"),
);
const soup = fc.array(token, { maxLength: 40 }).map((tokens) => tokens.join(""));

describe("normalizeVids properties", () => {
  it("never leaves duplicate or invalid vids, applies edits exactly and is idempotent", () => {
    fc.assert(
      fc.property(soup, fc.option(soup), (html, previous) => {
        const result = normalizeVids(html, previous ?? undefined);
        expect(applyEdits(html, result.edits)).toBe(result.html);
        for (let i = 1; i < result.edits.length; i++) {
          const before = result.edits[i - 1]!;
          expect(before.index + before.deleteCount).toBeLessThanOrEqual(result.edits[i]!.index);
        }
        const vids = vidsOf(result.html);
        expect(vids.every(isValidVid)).toBe(true);
        expect(new Set(vids).size).toBe(vids.length);
        expect(normalizeVids(result.html, result.html).edits).toEqual([]);
      }),
      { numRuns: 500 },
    );
  });
});

describe("normalizeVids attribute quoting", () => {
  it.each([
    [
      "an unclosed quote swallowing the next tag",
      '<div data-vid="aaaaaaaa /><x data-vid="y"><i>',
      '<div data-vid="n0000001"y"><i data-vid="n0000002">',
    ],
    [
      "a quoted value holding `>` and `<`",
      '<p data-vid="a>b<c">x</p>',
      '<p data-vid="n0000001">x</p>',
    ],
    ["an uppercase attribute name", '<p DATA-VID="ab">x</p>', '<p DATA-VID="n0000001">x</p>'],
    ["spaces around `=`", "<p data-vid = 'ab' >x</p>", "<p data-vid = 'n0000001' >x</p>"],
    ["an unquoted value ending in `/`", "<p data-vid=ab/>x", "<p data-vid=n0000001>x"],
    ["an `=` without a value", "<p data-vid=>x", "<p data-vid=n0000001>x"],
    [
      "a later duplicate attribute",
      '<p data-vid="ab" data-vid="aaaaaaaa">x',
      '<p data-vid="n0000001" data-vid="aaaaaaaa">x',
    ],
    ["an attribute named after the quote", '<p a="1"data-vid>x', '<p a="1"data-vid="n0000001">x'],
  ])("replaces only the value span with %s", (_name, input, expected) => {
    const result = normalize(input);
    expect(result.html).toBe(expected);
    expect(collectVidElements(result.html)).toHaveLength(collectVidElements(input).length);
    expect(normalize(result.html).edits).toEqual([]);
  });

  it("walks 20,000 nested elements without overflowing the stack", () => {
    const depth = 20_000;
    // `<span>` keeps parse5 linear; `<div>` nesting is quadratic inside the parser itself.
    const result = normalizeVids("<span>".repeat(depth) + "x");
    const elements = collectVidElements(result.html);
    expect(elements).toHaveLength(depth);
    expect(elements[depth - 1]!.depth).toBe(depth - 1);
    expect(normalizeVids(result.html).edits).toEqual([]);
  });
});

const ATTRIBUTES = [
  "",
  ' data-vid="aaaaaaaa"',
  " data-vid='bbbbbbbb'",
  " data-vid=cccccccc",
  ' DATA-VID="aaaaaaaa"',
  " Data-Vid=x",
  ' data-vid="aaaaaaaa',
  " data-vid='bbbbbbbb",
  ' data-vid="a>b"',
  " data-vid=a>b",
  " data-vid",
  " data-vid=",
  " data-vid = 'x'",
  ' data-vid="ab" data-vid="cccccccc"',
  ' a="1"data-vid="aaaaaaaa"',
  ' title="x>y"',
  " title='\"'",
  " =data-vid",
  ' data-vid="&#97;aaaaaaa"',
];

const adversarialTag = fc
  .record({
    tag: fc.constantFrom("div", "P", "span", "b", "svg", "path", "td", "br", "x-el"),
    attributes: fc.array(fc.constantFrom(...ATTRIBUTES), { maxLength: 3 }),
    end: fc.constantFrom(">", "/>", " >", "/"),
  })
  .map(({ tag, attributes, end }) => `<${tag}${attributes.join("")}${end}`);
const adversarialSoup = fc
  .array(fc.oneof(adversarialTag, token), { maxLength: 30 })
  .map((tokens) => tokens.join(""));

describe("normalizeVids adversarial quoting properties", () => {
  it("keeps tokenization, edits only vid spans and reaches a fixed point", () => {
    fc.assert(
      fc.property(adversarialSoup, (html) => {
        const result = normalizeVids(html);
        expect(applyEdits(html, result.edits)).toBe(result.html);
        for (const edit of result.edits) {
          expect(edit.insert).toMatch(/^( data-vid="|=")?[0-9a-z]{8}"?$/);
        }
        const before = collectVidElements(html);
        const after = collectVidElements(result.html);
        expect(after.map((e) => e.tagName)).toEqual(before.map((e) => e.tagName));
        const vids = after.map((e) => e.attribute?.value ?? "");
        expect(vids.every(isValidVid)).toBe(true);
        expect(new Set(vids).size).toBe(vids.length);
        expect(normalizeVids(result.html).edits).toEqual([]);
      }),
      { numRuns: 1000 },
    );
  });
});

describe("normalizeVids performance", () => {
  it("normalizes a ~200KB page quickly", () => {
    const block =
      "<section class='card'><h2>Title</h2><p>Some <b>bold</b> text and <a href='#'>a link</a>.</p><ul><li>one</li><li>two</li></ul></section>\n";
    const page = block.repeat(Math.ceil(200_000 / block.length));
    const first = normalizeVids(page);
    const start = performance.now();
    const again = normalizeVids(first.html, first.html);
    const elapsed = performance.now() - start;
    expect(again.edits).toEqual([]);
    // Generous bound to stay stable on slow CI machines; typical runs are well under 50ms.
    expect(elapsed).toBeLessThan(500);
  });
});
