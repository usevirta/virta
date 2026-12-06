import { applyEdits, normalizeVids } from "@virta/schema/vid";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { HtmlOpError, locate } from "./locate";
import {
  duplicate,
  insert,
  moveDown,
  moveTo,
  moveUp,
  remove,
  removeAttribute,
  setAttribute,
  setText,
  wrap,
} from "./ops";
import type { HtmlOpResult } from "./ops";
import type { TextEdit } from "@virta/schema/vid";

function vids(...letters: string[]): string[] {
  return letters.map((l) => l.repeat(8));
}
const [A, B, C, D, E] = vids("a", "b", "c", "d", "e") as [string, string, string, string, string];

function counter(): () => string {
  let n = 0;
  return () => `n${String(++n).padStart(7, "0")}`;
}

function applyBackToFront(text: string, edits: readonly TextEdit[]): string {
  let out = text;
  for (const edit of [...edits].reverse()) {
    out = out.slice(0, edit.index) + edit.insert + out.slice(edit.index + edit.deleteCount);
  }
  return out;
}

function checked(input: string, result: HtmlOpResult): string {
  expect(applyEdits(input, result.edits)).toBe(result.html);
  expect(applyBackToFront(input, result.edits)).toBe(result.html);
  return result.html;
}

/** Text before the first and after the last edit is unchanged. */
function expectLocal(input: string, result: HtmlOpResult, from: number, to: number): void {
  for (const edit of result.edits) {
    expect(edit.index).toBeGreaterThanOrEqual(from);
    expect(edit.index + edit.deleteCount).toBeLessThanOrEqual(to);
  }
  const shift = result.html.length - input.length;
  expect(result.html.slice(0, from)).toBe(input.slice(0, from));
  expect(result.html.slice(to + shift)).toBe(input.slice(to));
}

function errorCode(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof HtmlOpError ? error.code : `other: ${String(error)}`;
  }
  return undefined;
}

const PAGE = [
  `<header data-vid="${A}" class="top">`,
  `  <h1 data-vid="${B}">Title &amp; more</h1>`,
  `  <p data-vid="${C}">Some <b data-vid="${D}">bold</b> text</p>`,
  `</header>`,
  `<footer data-vid="${E}"></footer>`,
  ``,
].join("\n");

describe("setText", () => {
  it("replaces the content only, escaping markup", () => {
    const result = setText(PAGE, B, "a < b & <i>c</i>");
    checked(PAGE, result);
    expect(result.html).toContain(`<h1 data-vid="${B}">a &lt; b &amp; &lt;i&gt;c&lt;/i&gt;</h1>`);
    const start = PAGE.indexOf("Title");
    expectLocal(PAGE, result, start, start + "Title &amp; more".length);
  });

  it("removes child elements, like textContent", () => {
    const html = checked(PAGE, setText(PAGE, C, "plain"));
    expect(html).toContain(`<p data-vid="${C}">plain</p>`);
    expect(locate(html).elements.has(D)).toBe(false);
  });

  it("is idempotent and keeps a leading line break in <pre>", () => {
    const pre = `<pre data-vid="${A}">x</pre>`;
    const once = checked(pre, setText(pre, A, "\nline"));
    expect(once).toBe(`<pre data-vid="${A}">\n\nline</pre>`);
    expect(setText(once, A, "\nline").edits).toEqual([]);
    expect(setText(PAGE, B, "Title & more").edits).toEqual([]);
  });

  it("rejects void and raw text elements", () => {
    expect(errorCode(() => setText(`<img data-vid="${A}">`, A, "x"))).toBe("invalid-target");
    expect(errorCode(() => setText(`<iframe data-vid="${A}"></iframe>`, A, "x"))).toBe(
      "invalid-target",
    );
  });
});

describe("setAttribute / removeAttribute", () => {
  it("replaces a value span, escaping the value", () => {
    const result = setAttribute(PAGE, A, "class", 'a "b" <c>');
    checked(PAGE, result);
    expect(result.html).toContain(`<header data-vid="${A}" class="a &quot;b&quot; &lt;c&gt;">`);
    expect(result.edits).toHaveLength(1);
    expectLocal(PAGE, result, PAGE.indexOf('"top"'), PAGE.indexOf('"top"') + 5);
  });

  it("adds a new attribute after the last one", () => {
    const html = `<img data-vid="${A}" src=x.png/>`;
    const result = setAttribute(html, A, "alt", "A & B");
    expect(checked(html, result)).toBe(`<img data-vid="${A}" src=x.png/ alt="A &amp; B">`);
    expect(setAttribute(result.html, A, "ALT", "A & B").edits).toEqual([]);
  });

  it("works on SVG attributes", () => {
    const html = `<svg data-vid="${A}" viewBox="0 0 1 1"></svg>`;
    expect(checked(html, setAttribute(html, A, "viewBox", "0 0 2 2"))).toBe(
      `<svg data-vid="${A}" viewBox="0 0 2 2"></svg>`,
    );
  });

  it("removes every occurrence and is idempotent", () => {
    const html = `<a data-vid="${A}" href="/x" title=t href="/y">l</a>`;
    const once = checked(html, removeAttribute(html, A, "href"));
    expect(once).toBe(`<a data-vid="${A}" title=t>l</a>`);
    expect(removeAttribute(once, A, "href").edits).toEqual([]);
  });

  it("rejects the vid attribute and invalid names", () => {
    expect(errorCode(() => setAttribute(PAGE, A, "data-vid", "x"))).toBe("invalid-argument");
    expect(errorCode(() => removeAttribute(PAGE, A, "DATA-VID"))).toBe("invalid-argument");
    for (const name of ["a b", 'x"', "a>", "", "=a", "a/b"]) {
      expect(
        errorCode(() => setAttribute(PAGE, A, name, "1")),
        name,
      ).toBe("invalid-argument");
    }
  });
});

describe("insert", () => {
  it("inserts at an index on its own line and gives new elements vids", () => {
    const result = insert(PAGE, A, 1, '<p class="new">Hi <i>x</i></p>', { generateVid: counter() });
    const html = checked(PAGE, result);
    expect(html).toContain(
      `  <h1 data-vid="${B}">Title &amp; more</h1>\n  <p data-vid="n0000001" class="new">Hi <i data-vid="n0000002">x</i></p>\n  <p data-vid="${C}">`,
    );
    expect(result.created).toEqual(["n0000001"]);
    expect(normalizeVids(html).edits).toEqual([]);
    const at = PAGE.indexOf(`<p data-vid="${C}"`);
    expectLocal(PAGE, result, at, at);
  });

  it("appends after the last child and into empty parents", () => {
    const end = insert(PAGE, A, 2, "<hr>", { generateVid: counter() });
    expect(checked(PAGE, end)).toContain(`text</p>\n  <hr data-vid="n0000001">\n</header>`);
    const empty = insert(PAGE, E, 0, "<span>x</span>", { generateVid: counter() });
    expect(checked(PAGE, empty)).toContain(
      `<footer data-vid="${E}"><span data-vid="n0000001">x</span></footer>`,
    );
    const body = insert(PAGE, null, 2, "<main></main>", { generateVid: counter() });
    expect(checked(PAGE, body)).toContain(`</footer>\n<main data-vid="n0000001"></main>\n`);
  });

  it("parses the markup in the parent's context", () => {
    const table = `<table data-vid="${A}"><tbody data-vid="${B}"><tr data-vid="${C}"><td data-vid="${D}">1</td></tr></tbody></table>`;
    const html = checked(table, insert(table, C, 1, "<td>2</td>", { generateVid: counter() }));
    expect(html).toContain(`<td data-vid="${D}">1</td><td data-vid="n0000001">2</td></tr>`);
  });

  it("gives a pasted element a new vid when its vid is already in the page", () => {
    const result = insert(PAGE, E, 0, `<i data-vid="${D}">copy</i>`, { generateVid: counter() });
    const html = checked(PAGE, result);
    expect(html).toContain(`<b data-vid="${D}">bold</b>`);
    expect(html).toContain(`<i data-vid="n0000001">copy</i>`);
  });

  it("rejects incomplete markup and markup the destination would reparse", () => {
    for (const markup of ["<div>", "</header><p>x</p>", "a</span>b", "<p>a<p>b", "<td>x</td>"]) {
      expect(
        errorCode(() => insert(PAGE, A, 0, markup)),
        markup,
      ).toBe("invalid-html");
    }
    expect(errorCode(() => insert(PAGE, C, 0, "<div>x</div>"))).toBe("unsafe-edit");
    expect(errorCode(() => insert(`<img data-vid="${A}">`, A, 0, "<b></b>"))).toBe(
      "invalid-target",
    );
    expect(errorCode(() => insert(PAGE, A, 3, "<b></b>"))).toBe("invalid-argument");
    expect(errorCode(() => insert(PAGE, "zzzzzzzz", 0, "<b></b>"))).toBe("unknown-vid");
  });
});

describe("duplicate", () => {
  it("keeps the original vids on the original and gives the copy new ones", () => {
    const result = duplicate(PAGE, C, { generateVid: counter() });
    const html = checked(PAGE, result);
    expect(html).toContain(
      `  <p data-vid="${C}">Some <b data-vid="${D}">bold</b> text</p>\n  <p data-vid="n0000001">Some <b data-vid="n0000002">bold</b> text</p>\n</header>`,
    );
    expect(result.created).toEqual(["n0000001"]);
    const tree = locate(html);
    expect(tree.elements.get(C)!.start).toBe(PAGE.indexOf(`<p data-vid="${C}"`));
    expect(tree.elements.get(D)!.parent).toBe(C);
    const end = PAGE.indexOf("</header>") - 1;
    expectLocal(PAGE, result, end, end);
  });

  it("duplicates inline elements in place", () => {
    const html = checked(PAGE, duplicate(PAGE, D, { generateVid: counter() }));
    expect(html).toContain(`<b data-vid="${D}">bold</b><b data-vid="n0000001">bold</b> text`);
  });
});

describe("remove", () => {
  it("removes the element and its line", () => {
    const result = remove(PAGE, B);
    expect(checked(PAGE, result)).toBe(
      PAGE.replace(`  <h1 data-vid="${B}">Title &amp; more</h1>\n`, ""),
    );
    expect(remove(PAGE, D).html).toContain(`<p data-vid="${C}">Some  text</p>`);
    expect(errorCode(() => remove(result.html, B))).toBe("unknown-vid");
  });

  it("removes the last line of the page", () => {
    const html = `<p data-vid="${A}">a</p>\n<p data-vid="${B}">b</p>`;
    expect(checked(html, remove(html, B))).toBe(`<p data-vid="${A}">a</p>`);
  });
});

describe("wrap", () => {
  it("wraps the element in a new container with a vid", () => {
    const result = wrap(PAGE, D, "span", { generateVid: counter() });
    expect(checked(PAGE, result)).toContain(
      `Some <span data-vid="n0000001"><b data-vid="${D}">bold</b></span> text`,
    );
    expect(result.created).toEqual(["n0000001"]);
    expect(locate(result.html).elements.get(D)!.parent).toBe("n0000001");
  });

  it("rejects invalid tags and wrappers the parser would move", () => {
    for (const tag of ["img", "script", "Div", "a b", "", "template"]) {
      expect(
        errorCode(() => wrap(PAGE, D, tag)),
        tag,
      ).toBe("invalid-argument");
    }
    expect(errorCode(() => wrap(PAGE, D, "div"))).toBe("unsafe-edit");
  });
});

describe("moveTo / moveUp / moveDown", () => {
  it("moves an element with its vid and subtree, keeping lines tidy", () => {
    const result = moveTo(PAGE, C, null, 2);
    const html = checked(PAGE, result);
    expect(html).toBe(
      [
        `<header data-vid="${A}" class="top">`,
        `  <h1 data-vid="${B}">Title &amp; more</h1>`,
        `</header>`,
        `<footer data-vid="${E}"></footer>`,
        `<p data-vid="${C}">Some <b data-vid="${D}">bold</b> text</p>`,
        ``,
      ].join("\n"),
    );
    const tree = locate(html);
    expect(tree.elements.get(C)!.parent).toBeNull();
    expect(tree.elements.get(D)!.parent).toBe(C);
    expect(moveTo(html, C, null, 2).edits).toEqual([]);
  });

  it("moves into another parent", () => {
    const html = checked(PAGE, moveTo(PAGE, D, E, 0));
    expect(html).toContain(`<p data-vid="${C}">Some  text</p>`);
    expect(html).toContain(`<footer data-vid="${E}"><b data-vid="${D}">bold</b></footer>`);
  });

  it("swaps siblings and is a no-op at the ends", () => {
    const down = checked(PAGE, moveDown(PAGE, B));
    expect(down).toContain(
      `  <p data-vid="${C}">Some <b data-vid="${D}">bold</b> text</p>\n  <h1 data-vid="${B}">Title &amp; more</h1>\n</header>`,
    );
    expect(checked(down, moveUp(down, B))).toBe(PAGE);
    expect(moveUp(PAGE, B).edits).toEqual([]);
    expect(moveDown(PAGE, C).edits).toEqual([]);
  });

  it("rejects moving an element into itself", () => {
    expect(errorCode(() => moveTo(PAGE, A, C, 0))).toBe("invalid-target");
    expect(errorCode(() => moveTo(PAGE, A, A, 0))).toBe("invalid-target");
    expect(errorCode(() => moveTo(PAGE, C, A, 3))).toBe("invalid-argument");
  });
});

describe("review cases", () => {
  it("refuses text the parser would move out of a table", () => {
    const table = `<table data-vid="${A}"><tbody data-vid="${B}"><tr data-vid="${C}"><td data-vid="${D}">x</td></tr></tbody></table>`;
    for (const parent of [A, B, C]) {
      expect(
        errorCode(() => insert(table, parent, 0, "hello")),
        parent,
      ).toBe("invalid-html");
    }
    expect(insert(table, A, 0, " <!-- c --> ").edits).toHaveLength(1);
    const bare = `<table data-vid="${A}"><tr data-vid="${B}"><td data-vid="${C}">a</td></tr></table>`;
    const html = checked(
      bare,
      insert(bare, A, 1, "<tr><td>b</td></tr>", { generateVid: counter() }),
    );
    expect(html).toContain(
      `</tr><tr data-vid="n0000001"><td data-vid="n0000002">b</td></tr></table>`,
    );
  });

  it("refuses markup whose tags the parser would drop in the page", () => {
    const select = `<select data-vid="${A}"><option data-vid="${B}">a</option></select>`;
    expect(errorCode(() => insert(select, B, 0, "<span>x</span>"))).toBe("unsafe-edit");
    expect(errorCode(() => insert(select, A, 0, "<div>x</div>"))).toBe("invalid-html");
  });

  it("refuses removals that would join the neighbouring text into markup", () => {
    const entity = `<p data-vid="${A}">&am<b data-vid="${B}">x</b>p;</p>`;
    expect(errorCode(() => remove(entity, B))).toBe("unsafe-edit");
    const tag = `<div data-vid="${A}"><p data-vid="${C}">a<<b data-vid="${B}">x</b>/p>after</p></div>`;
    expect(errorCode(() => remove(tag, B))).toBe("unsafe-edit");
    expect(errorCode(() => moveTo(tag, B, A, 0))).toBe("unsafe-edit");
    const safe = `<p data-vid="${A}">a &amp; <b data-vid="${B}">x</b> b</p>`;
    expect(checked(safe, remove(safe, B))).toBe(`<p data-vid="${A}">a &amp;  b</p>`);
  });

  it("gives pasted markup fresh vids, before or after the original", () => {
    const html = `<div data-vid="${A}">x<span data-vid="${B}">q</span></div>`;
    for (const index of [0, 1]) {
      const result = insert(html, A, index, `<span data-vid="${B}">y</span>`, {
        generateVid: counter(),
      });
      const out = checked(html, result);
      expect(out).toContain(`<span data-vid="${B}">q</span>`);
      expect(out).toContain(`<span data-vid="n0000001">y</span>`);
      expect(result.created).toEqual(["n0000001"]);
    }
  });

  it("never keeps a vid written in inserted markup, even one no longer in the page", () => {
    const html = `<div data-vid="${A}">x</div>`;
    const out = insert(html, A, 0, `<i data-vid="zzzzzzzz"><b data-vid=yyyyyyyy>y</b></i>`, {
      generateVid: counter(),
    }).html;
    expect(out).toBe(
      `<div data-vid="${A}">x<i data-vid="n0000001"><b data-vid="n0000002">y</b></i></div>`,
    );
  });

  it("keeps line breaks at the start of <pre> and its whitespace as written", () => {
    const empty = `<pre data-vid="${A}"></pre>`;
    const out = checked(empty, insert(empty, A, 0, "\nhello", { generateVid: counter() }));
    expect(out).toBe(`<pre data-vid="${A}">\n\nhello</pre>`);
    expect(locate(out).elements.get(A)!.node.childNodes.length).toBe(1);
    const first = `<pre data-vid="${A}"><b data-vid="${B}">x</b>\nnext</pre>`;
    expect(checked(first, remove(first, B))).toBe(`<pre data-vid="${A}">\n\nnext</pre>`);
    const lines = `<pre data-vid="${A}">\n  <b data-vid="${B}">x</b>\n</pre>`;
    expect(checked(lines, duplicate(lines, B, { generateVid: counter() }))).toBe(
      `<pre data-vid="${A}">\n  <b data-vid="${B}">x</b><b data-vid="n0000001">x</b>\n</pre>`,
    );
    expect(checked(lines, remove(lines, B))).toBe(`<pre data-vid="${A}">\n  \n</pre>`);
  });

  it("replaces unquoted and single-quoted vids without touching the next attribute", () => {
    const page = `<div data-vid="${A}">x</div>`;
    const inserted = insert(page, A, 0, `<span data-vid=zzzzzzzz class="keep">y</span>`, {
      generateVid: counter(),
    });
    expect(checked(page, inserted)).toBe(
      `<div data-vid="${A}">x<span data-vid="n0000001" class="keep">y</span></div>`,
    );
    const html = `<div data-vid="${A}"><p data-vid=${B} class=k><b data-vid=${C} title=t>x</b><i data-vid='${D}' lang=en>i</i></p></div>`;
    expect(checked(html, duplicate(html, B, { generateVid: counter() }))).toBe(
      `<div data-vid="${A}"><p data-vid=${B} class=k><b data-vid=${C} title=t>x</b><i data-vid='${D}' lang=en>i</i></p>` +
        `<p data-vid="n0000001" class=k><b data-vid="n0000002" title=t>x</b><i data-vid='n0000003' lang=en>i</i></p></div>`,
    );
  });

  it("refuses non-breaking spaces directly in a table, written or as entities", () => {
    const table = `<table data-vid="${A}"><tbody data-vid="${B}"><tr data-vid="${C}"><td data-vid="${D}">x</td></tr></tbody></table>`;
    for (const markup of ["&nbsp;", "\u00a0", " &#160; "]) {
      expect(
        errorCode(() => insert(table, C, 0, markup)),
        markup,
      ).toBe("invalid-html");
      expect(
        errorCode(() => insert(table, A, 0, markup)),
        markup,
      ).toBe("invalid-html");
    }
  });

  it("keeps a CRLF after the first child of <pre> visible", () => {
    const pre = `<div data-vid="${A}"></div><pre data-vid="${B}"><b data-vid="${C}">x</b>\r\nnext</pre>`;
    expect(checked(pre, remove(pre, C))).toBe(
      `<div data-vid="${A}"></div><pre data-vid="${B}">\r\n\r\nnext</pre>`,
    );
    expect(checked(pre, moveTo(pre, C, A, 0))).toBe(
      `<div data-vid="${A}"><b data-vid="${C}">x</b></div><pre data-vid="${B}">\r\n\r\nnext</pre>`,
    );
  });

  it("drops id attributes from a duplicate", () => {
    const html = `<div data-vid="${A}"><label data-vid="${B}" for="f" id="l">L <input data-vid="${C}" ID=f aria-labelledby="l"></label></div>`;
    const out = checked(html, duplicate(html, B, { generateVid: counter() }));
    expect(out).toBe(
      `<div data-vid="${A}"><label data-vid="${B}" for="f" id="l">L <input data-vid="${C}" ID=f aria-labelledby="l"></label><label data-vid="n0000001" for="f">L <input data-vid="n0000002" aria-labelledby="l"></label></div>`,
    );
  });
});

describe("properties", () => {
  type Tag =
    | "div"
    | "section"
    | "p"
    | "span"
    | "b"
    | "a"
    | "ul"
    | "li"
    | "table"
    | "tbody"
    | "tr"
    | "td"
    | "select"
    | "option"
    | "pre"
    | "svg"
    | "circle"
    | "img"
    | "br";
  const PHRASING: readonly Tag[] = ["span", "b", "a", "img", "br", "svg", "select"];
  const FLOW: readonly Tag[] = ["div", "section", "p", "ul", "table", "pre", ...PHRASING];
  /** Content model of the generated pages: every page parses exactly as written. */
  const CHILDREN: Record<Tag, readonly Tag[]> = {
    div: FLOW,
    section: FLOW,
    li: FLOW,
    td: FLOW,
    p: PHRASING,
    span: PHRASING,
    b: PHRASING,
    pre: PHRASING,
    a: PHRASING.filter((t) => t !== "a"),
    ul: ["li"],
    table: ["tbody"],
    tbody: ["tr"],
    tr: ["td"],
    select: ["option"],
    svg: ["circle"],
    option: [],
    circle: [],
    img: [],
    br: [],
  };
  const NO_TEXT: ReadonlySet<Tag> = new Set([
    "ul",
    "table",
    "tbody",
    "tr",
    "select",
    "svg",
    "circle",
    "img",
    "br",
  ]);
  const TEXTS = ["t", "é😀", "a b", "x\r\ny"];
  const BLOCK: ReadonlySet<Tag> = new Set([
    "div",
    "section",
    "ul",
    "li",
    "table",
    "tbody",
    "tr",
    "td",
    "select",
    "svg",
  ]);

  /** Builds a page from a tape of numbers, so fast-check shrinks pages by shrinking the tape. */
  function build(tape: readonly number[], bom: boolean, crlf: boolean, pretty: boolean): string {
    let position = 0;
    let n = 0;
    const next = (max: number) => (max <= 0 ? 0 : (tape[position++] ?? 0) % max);
    const newline = crlf ? "\r\n" : "\n";
    const render = (tag: Tag, depth: number, inA: boolean, indent: string): string => {
      const vid = `v${String(++n).padStart(7, "0")}`;
      if (tag === "img") return `<img data-vid="${vid}" alt="">`;
      if (tag === "br") return `<br data-vid="${vid}">`;
      if (tag === "circle") return `<circle data-vid="${vid}" r="1"/>`;
      const allowed = CHILDREN[tag].filter((t) => !(inA && t === "a"));
      const parts: string[] = [];
      if (!NO_TEXT.has(tag) && next(2) === 0) parts.push(TEXTS[next(TEXTS.length)]!);
      const count = depth > 0 ? next(4) : 0;
      for (let i = 0; i < count && allowed.length > 0; i++) {
        const child = allowed[next(allowed.length)]!;
        if (!NO_TEXT.has(tag) && tag !== "option" && next(6) === 0) parts.push("<!-- c -->");
        parts.push(render(child, depth - 1, inA || tag === "a", `${indent}  `));
      }
      if (tag === "option" && parts.length === 0) parts.push("o");
      const open = [
        `<${tag} data-vid="${vid}">`,
        `<${tag} data-vid=${vid} class=k>`,
        `<${tag} title="t" data-vid='${vid}'>`,
      ][next(3)];
      const close = `</${tag}>`;
      if (pretty && BLOCK.has(tag) && parts.length > 0) {
        const inner = parts.map((part) => `${indent}  ${part}`).join(newline);
        return `${open}${newline}${inner}${newline}${indent}${close}`;
      }
      return `${open}${parts.join("")}${close}`;
    };
    const roots = Array.from({ length: 1 + next(3) }, () =>
      render(FLOW[next(FLOW.length)]!, 3, false, ""),
    );
    return (bom ? "﻿" : "") + roots.join(pretty ? newline : "") + newline;
  }

  const page = fc
    .tuple(
      fc.array(fc.nat(1000), { minLength: 20, maxLength: 120 }),
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
    )
    .map(([tape, bom, crlf, pretty]) => build(tape, bom, crlf, pretty));

  it("generates pages that parse exactly as written", () => {
    fc.assert(
      fc.property(page, (html) => {
        const tree = locate(html);
        expect(normalizeVids(html).edits).toEqual([]);
        expect(tree.elements.size).toBe(html.match(/data-vid=/g)!.length);
      }),
    );
  });

  it("keeps vids, stays normalized and refuses only documented cases", () => {
    fc.assert(
      fc.property(
        page,
        fc.nat(),
        fc.nat(),
        fc.nat(5),
        fc.integer({ min: 0, max: 8 }),
        (html, i, j, index, op) => {
          const before = locate(html);
          const all = [...before.elements.keys()];
          const vid = all[i % all.length]!;
          const other = all[j % all.length]!;
          const tagOf = (v: string | null) =>
            (v === null ? "div" : before.elements.get(v)!.tagName) as Tag;
          const insideA = (v: string | null): boolean =>
            v !== null && (tagOf(v) === "a" || insideA(before.elements.get(v)!.parent));
          const hasA = (v: string): boolean =>
            tagOf(v) === "a" || before.elements.get(v)!.children.some(hasA);
          const fits = (child: Tag, parent: string | null) =>
            (parent === null ? FLOW : CHILDREN[tagOf(parent)]).includes(child);
          const parentOf = before.elements.get(vid)!.parent;

          const contains = (ancestor: string, v: string | null): boolean =>
            v !== null && (v === ancestor || contains(ancestor, before.elements.get(v)!.parent));
          const childCount = before.elements.get(other)!.children.length;
          const siblings = before.elements.get(other)!.children.filter((c) => c !== vid).length;

          let result: HtmlOpResult;
          const options = { generateVid: counter() };
          const run: (() => HtmlOpResult)[] = [
            () => setText(html, vid, `x<${i}>`),
            () => setAttribute(html, vid, "title", `t"${j}`),
            () => removeAttribute(html, vid, "title"),
            () => insert(html, other, Math.min(index, childCount), "<span>n</span>", options),
            () => duplicate(html, vid, options),
            () => remove(html, vid),
            () => wrap(html, vid, "div", options),
            () => moveTo(html, vid, other, Math.min(index, siblings)),
            () => (j % 2 ? moveUp(html, vid) : moveDown(html, vid)),
          ];
          // Documented refusals, forced by the HTML parser: [allowed codes, when] per operation.
          // Attribute edits, duplicate, remove and moving among siblings are never refused.
          const documented: Partial<Record<number, [readonly string[], boolean][]>> = {
            // Void elements take no text; text in a table is foster-parented; <circle/> is self-closed.
            0: [
              [["invalid-target"], ["img", "br"].includes(tagOf(vid))],
              [["unsafe-edit"], ["table", "tbody", "tr", "circle"].includes(tagOf(vid))],
            ],
            // A <span> where the content model refuses it is dropped, moved or rejected.
            3: [[["invalid-target", "invalid-html", "unsafe-edit"], !fits("span", other)]],
            // A <div> wrapper where the content model refuses it, or around what it cannot hold.
            6: [[["unsafe-edit"], !fits("div", parentOf) || !CHILDREN.div.includes(tagOf(vid))]],
            7: [
              [["invalid-target"], contains(vid, other) || ["img", "br"].includes(tagOf(other))],
              [["unsafe-edit"], !fits(tagOf(vid), other) || (insideA(other) && hasA(vid))],
            ],
          };
          try {
            result = run[op]!();
          } catch (error) {
            expect(error).toBeInstanceOf(HtmlOpError);
            const code = (error as HtmlOpError).code;
            const allowed = (documented[op] ?? []).some(
              ([codes, when]) => when && codes.includes(code),
            );
            expect(allowed, `op ${op}: ${code}`).toBe(true);
            return;
          }
          expect(applyBackToFront(html, result.edits)).toBe(result.html);
          expect(normalizeVids(result.html).edits).toEqual([]);
          const after = locate(result.html);
          const removed = new Set<string>();
          if (op === 0 || op === 5) {
            const drop = (v: string) => {
              for (const c of before.elements.get(v)!.children) {
                removed.add(c);
                drop(c);
              }
            };
            drop(vid);
            if (op === 5) removed.add(vid);
          }
          for (const [v, element] of before.elements) {
            if (removed.has(v)) expect(after.elements.has(v)).toBe(false);
            else expect(after.elements.get(v)!.tagName).toBe(element.tagName);
          }
          // Applying the same operation again changes nothing where it is idempotent.
          if (op === 0) expect(setText(result.html, vid, `x<${i}>`).edits).toEqual([]);
          if (op === 1) expect(setAttribute(result.html, vid, "title", `t"${j}`).edits).toEqual([]);
          if (op === 2) expect(removeAttribute(result.html, vid, "title").edits).toEqual([]);
          if (op === 4) {
            // The copy is the original with new vids, whatever the quoting of the old ones.
            const strip = (text: string) =>
              text.replace(/data-vid=("[^"]*"|'[^']*'|[^\t\n\f\r >]*)/g, "data-vid");
            const { start, end } = before.elements.get(vid)!;
            const copy = after.elements.get(result.created[0]!)!;
            expect(strip(result.html.slice(copy.start, copy.end))).toBe(
              strip(html.slice(start, end)),
            );
          }
          if (op === 7) {
            const target = after.elements.get(other)!.children.indexOf(vid);
            expect(moveTo(result.html, vid, other, target).edits).toEqual([]);
          }
        },
      ),
      { numRuns: 500 },
    );
  });
});
