import { applyEdits } from "@virta/schema/vid";
import fc from "fast-check";
import { parse } from "postcss";
import { describe, expect, it } from "vitest";
import { breakpointMedia, ManagedCssError, parseMediaParams, readDeclarations } from "./read";
import { ensureClass, removeVid, setDeclarations } from "./write";
import type { ManagedBreakpoints } from "./read";
import type { TextEdit } from "@virta/schema/vid";

const BREAKPOINTS: ManagedBreakpoints = {
  breakpoints: [
    { id: "desktop", width: 1440 },
    { id: "tablet", width: 768 },
    { id: "mobile", width: 390 },
    { id: "wide", width: 1920 },
  ],
  defaultBreakpointId: "desktop",
};
const A = "aaaaaaaa";
const B = "bbbbbbbb";

function set(css: string, decls: Record<string, string | null>, breakpoint = "desktop", vid = A) {
  const result = setDeclarations(css, { vid, breakpoint, decls }, BREAKPOINTS);
  expect(applyEdits(css, result.edits)).toBe(result.css);
  return result.css;
}

/** Applies edits back to front, one at a time, the way they are applied to a `Y.Text`. */
function applyBackToFront(text: string, edits: readonly TextEdit[]): string {
  let out = text;
  for (const edit of [...edits].reverse()) {
    out = out.slice(0, edit.index) + edit.insert + out.slice(edit.index + edit.deleteCount);
  }
  return out;
}

function errorCode(run: () => unknown): string | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof ManagedCssError ? error.code : "other";
  }
  return undefined;
}

describe("breakpointMedia (desktop-first)", () => {
  it("writes base rules for the default and max/min-width for narrower/wider breakpoints", () => {
    expect(breakpointMedia("desktop", BREAKPOINTS)).toBeNull();
    expect(breakpointMedia("tablet", BREAKPOINTS)).toEqual({ feature: "max-width", width: 768 });
    expect(breakpointMedia("wide", BREAKPOINTS)).toEqual({ feature: "min-width", width: 1920 });
  });

  it("rejects unknown breakpoints and widths equal to the default", () => {
    expect(errorCode(() => breakpointMedia("watch", BREAKPOINTS))).toBe("unknown-breakpoint");
    const clash = {
      ...BREAKPOINTS,
      breakpoints: [...BREAKPOINTS.breakpoints, { id: "x", width: 1440 }],
    };
    expect(errorCode(() => breakpointMedia("x", clash))).toBe("breakpoint-conflict");
  });
});

describe("breakpoint widths", () => {
  it("accepts 1..100000 px and rejects anything else", () => {
    for (const width of [0, 0.5, -1, 1e21, 100001, Number.NaN, Number.POSITIVE_INFINITY]) {
      const settings = {
        breakpoints: [
          { id: "d", width: 1440 },
          { id: "x", width },
        ],
        defaultBreakpointId: "d",
      };
      expect(
        errorCode(() => breakpointMedia("x", settings)),
        String(width),
      ).toBe("invalid-argument");
    }
    const ok = {
      breakpoints: [
        { id: "d", width: 1440 },
        { id: "x", width: 767.5 },
      ],
      defaultBreakpointId: "d",
    };
    const css = setDeclarations("", { vid: A, breakpoint: "x", decls: { gap: "1px" } }, ok).css;
    expect(css).toContain("@media (max-width: 767.5px)");
    expect(readDeclarations(css, A, "x", ok)).toEqual({ gap: "1px" });
  });
});

describe("setDeclarations", () => {
  it("edits a sheet starting with a byte order mark at the right offsets", () => {
    const bom = `\uFEFF.foo { color: red; }\n.virta-${A} {\n  color: red;\n}`;
    expect(set(bom, { color: "blue" })).toBe(
      `\uFEFF.foo { color: red; }\n.virta-${A} {\n  color: blue;\n}`,
    );
    expect(set(bom, { margin: "0" })).toBe(
      `\uFEFF.foo { color: red; }\n.virta-${A} {\n  color: red;\n  margin: 0;\n}`,
    );
    expect(set(bom, { color: null })).toBe("\uFEFF.foo { color: red; }");
    expect(set(bom, { color: "pink" }, "tablet", B)).toBe(
      `${bom}\n\n@media (max-width: 768px) {\n  .virta-${B} {\n    color: pink;\n  }\n}`,
    );
    expect(set("\uFEFF", { color: "red" })).toBe(`\uFEFF.virta-${A} {\n  color: red;\n}\n`);
    const removed = removeVid(bom, A);
    expect(applyBackToFront(bom, removed.edits)).toBe(removed.css);
    expect(removed.css).toBe("\uFEFF.foo { color: red; }");
  });

  it("writes base declarations before the media blocks, not to a rule after them", () => {
    const css = [
      `.virta-${A} {\n  color: red;\n}`,
      `@media (max-width: 768px) {\n  .virta-${A} {\n    color: blue;\n  }\n}`,
      `.virta-${A} {\n  gap: 1px;\n  margin: 0;\n}`,
      "",
    ].join("\n");
    expect(set(css, { padding: "2px", gap: "3px" })).toBe(
      [
        `.virta-${A} {\n  color: red;\n  padding: 2px;\n  gap: 3px;\n}`,
        `@media (max-width: 768px) {\n  .virta-${A} {\n    color: blue;\n  }\n}`,
        `.virta-${A} {\n  margin: 0;\n}`,
        "",
      ].join("\n"),
    );
    const late = `@media (max-width: 768px) {\n  .x { top: 0 }\n}\n.virta-${A} { gap: 1px }\n`;
    expect(set(late, { gap: "2px" })).toBe(
      `.virta-${A} {\n  gap: 2px;\n}\n\n@media (max-width: 768px) {\n  .x { top: 0 }\n}\n`,
    );
  });

  it("reports a value the sheet cannot read back as invalid-value", () => {
    expect(errorCode(() => set("", { color: "red\\3b x: y" }))).toBe("invalid-value");
  });

  it("creates a rule", () => {
    expect(set("", { display: "flex", gap: "8px" })).toBe(
      `.virta-${A} {\n  display: flex;\n  gap: 8px;\n}\n`,
    );
  });

  it("updates a value in place, touching only the value", () => {
    const css = `.virta-${A} {\n  display: flex;\n  gap:8px;\n}\n`;
    const result = setDeclarations(
      css,
      { vid: A, breakpoint: "desktop", decls: { gap: "12px" } },
      BREAKPOINTS,
    );
    expect(result.css).toBe(`.virta-${A} {\n  display: flex;\n  gap:12px;\n}\n`);
    expect(result.edits).toEqual([{ index: css.indexOf("8px"), deleteCount: 3, insert: "12px" }]);
  });

  it("deletes a value", () => {
    const css = `.virta-${A} {\n  display: flex;\n  gap: 8px;\n  color: red;\n}\n`;
    expect(set(css, { gap: null })).toBe(`.virta-${A} {\n  display: flex;\n  color: red;\n}\n`);
    expect(set(css, { display: null })).toBe(`.virta-${A} {\n  gap: 8px;\n  color: red;\n}\n`);
    expect(set(css, { color: null })).toBe(`.virta-${A} {\n  display: flex;\n  gap: 8px;\n}\n`);
  });

  it("removes a rule left empty", () => {
    const css = `.virta-${B} {\n  color: red;\n}\n\n.virta-${A} {\n  gap: 8px;\n}\n`;
    expect(set(css, { gap: null })).toBe(`.virta-${B} {\n  color: red;\n}\n`);
    const first = `.virta-${A} {\n  gap: 8px;\n}\n\n.virta-${B} {\n  color: red;\n}\n`;
    expect(set(first, { gap: null })).toBe(`.virta-${B} {\n  color: red;\n}\n`);
  });

  it("writes breakpoint overrides in @media blocks, removing a block left empty", () => {
    let css = set("", { gap: "8px" });
    css = set(css, { gap: "4px" }, "tablet");
    expect(css).toBe(
      `.virta-${A} {\n  gap: 8px;\n}\n\n@media (max-width: 768px) {\n  .virta-${A} {\n    gap: 4px;\n  }\n}\n`,
    );
    expect(readDeclarations(css, A, "tablet", BREAKPOINTS)).toEqual({ gap: "4px" });
    expect(readDeclarations(css, A, "desktop", BREAKPOINTS)).toEqual({ gap: "8px" });
    expect(readDeclarations(css, A, "mobile", BREAKPOINTS)).toEqual({});
    css = set(css, { gap: "2px" }, "tablet", B);
    expect(css).toContain(`  .virta-${B} {\n    gap: 2px;\n  }\n}`);
    css = set(css, { gap: null }, "tablet", B);
    css = set(css, { gap: null }, "tablet");
    expect(css).toBe(`.virta-${A} {\n  gap: 8px;\n}\n`);
  });

  it("orders media blocks for the cascade whatever the writing order", () => {
    const orders = [
      ["mobile", "tablet", "wide", "desktop"],
      ["wide", "desktop", "mobile", "tablet"],
      ["tablet", "mobile", "desktop", "wide"],
    ];
    const outputs = orders.map((order) =>
      order.reduce((css, breakpoint) => set(css, { gap: `${breakpoint}` }, breakpoint), ""),
    );
    for (const css of outputs) {
      const positions = [
        css.indexOf(`.virta-${A} {\n  gap: desktop`),
        css.indexOf("@media (min-width: 1920px)"),
        css.indexOf("@media (max-width: 768px)"),
        css.indexOf("@media (max-width: 390px)"),
      ];
      expect(positions.every((p) => p >= 0)).toBe(true);
      expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    }
    expect(new Set(outputs).size).toBe(1);
  });

  it("keeps declaration order stable: updates in place, new properties appended", () => {
    let css = set("", { display: "flex", gap: "8px" });
    css = set(css, { color: "red", display: "grid" });
    css = set(css, { gap: "2px" });
    expect(css).toBe(`.virta-${A} {\n  display: grid;\n  gap: 2px;\n  color: red;\n}\n`);
    expect(Object.keys(readDeclarations(css, A, "desktop", BREAKPOINTS))).toEqual([
      "display",
      "gap",
      "color",
    ]);
  });

  it("preserves hand-written rules, comments and formatting outside the element's rules", () => {
    const css = [
      "/* layout */",
      "body{margin:0}",
      `.virta-${A}:hover { color: blue }`,
      `.virta-${A} , .card { color: green }`,
      "@media (max-width: 768px) {",
      "  .card { padding: 0 }",
      "}",
      "@supports (display: grid) { .grid { display: grid } }",
      "",
    ].join("\n");
    let out = set(css, { color: "red" });
    out = set(out, { color: "pink" }, "tablet");
    out = set(out, { gap: "1px" }, "mobile");
    expect(out).toBe(
      [
        "/* layout */",
        "body{margin:0}",
        `.virta-${A}:hover { color: blue }`,
        `.virta-${A} , .card { color: green }`,
        `.virta-${A} {`,
        "  color: red;",
        "}",
        "",
        "@media (max-width: 768px) {",
        "  .card { padding: 0 }",
        `  .virta-${A} {`,
        "    color: pink;",
        "  }",
        "}",
        "",
        "@media (max-width: 390px) {",
        `  .virta-${A} {`,
        "    gap: 1px;",
        "  }",
        "}",
        "@supports (display: grid) { .grid { display: grid } }",
        "",
      ].join("\n"),
    );
    out = removeVid(out, A).css;
    expect(out).toBe(
      [
        "/* layout */",
        "body{margin:0}",
        `.virta-${A}:hover { color: blue }`,
        `.virta-${A} , .card { color: green }`,
        "",
        "@media (max-width: 768px) {",
        "  .card { padding: 0 }",
        "}",
        "@supports (display: grid) { .grid { display: grid } }",
        "",
      ].join("\n"),
    );
  });

  it("handles minified and hand-edited rules", () => {
    const css = `.virta-${A}{color:red}.x{top:0}`;
    expect(set(css, { gap: "1px" })).toBe(`.virta-${A}{color:red;gap: 1px;}.x{top:0}`);
    expect(set(css, { color: null })).toBe(".x{top:0}");
    expect(set(`.virta-${A}{color:red !important ;}`, { color: "blue" })).toBe(
      `.virta-${A}{color:blue ;}`,
    );
  });

  it("updates the effective declaration when a property is written twice", () => {
    const css = `.virta-${A} {\n  color: red;\n}\n.virta-${A} {\n  color: blue;\n}\n`;
    expect(set(css, { color: "green" })).toBe(
      `.virta-${A} {\n  color: red;\n}\n.virta-${A} {\n  color: green;\n}\n`,
    );
    expect(set(css, { color: null })).toBe("\n");
  });

  it("is idempotent and normalizes priority and case", () => {
    const once = set("", { COLOR: "red !IMPORTANT", "--Brand": " #fff " });
    expect(readDeclarations(once, A, "desktop", BREAKPOINTS)).toEqual({
      color: "red !important",
      "--Brand": "#fff",
    });
    const again = setDeclarations(
      once,
      { vid: A, breakpoint: "desktop", decls: { color: "red !important", "--Brand": "#fff" } },
      BREAKPOINTS,
    );
    expect(again.edits).toEqual([]);
  });

  it("rejects values and names that could break out of the declaration", () => {
    const bad = [
      "red; background: blue",
      "red } .evil { color: red",
      "{",
      "url(x;y)",
      'url("a)',
      "calc(1px",
      "1px)",
      "red /* x",
      "a\\",
      "x !important !important",
      "<!-- x",
      "--> x",
      '"line\nbreak"',
      "",
      "  ",
      "\u0000",
    ];
    for (const value of bad) {
      expect(
        errorCode(() => set("", { color: value })),
        value,
      ).toBe("invalid-value");
    }
    for (const prop of ["color;", "a b", "--", "1x", "--a{", "__proto__", ""]) {
      expect(
        errorCode(() => set("", { [prop]: "1" })),
        prop,
      ).toBe("invalid-property");
    }
    expect(set("", { content: '"a;}{"', "font-family": "'A B', sans-serif" })).toContain(
      `content: "a;}{";`,
    );
  });

  it("rejects invalid vids and unparsable sheets", () => {
    expect(errorCode(() => set("", { color: "red" }, "desktop", "x"))).toBe("invalid-vid");
    expect(errorCode(() => set(".a {", { color: "red" }))).toBe("invalid-css");
  });
});

describe("removeVid", () => {
  it("removes the element's rules everywhere and leaves others", () => {
    let css = set("", { color: "red" }, "desktop", B);
    css = set(css, { color: "red" });
    css = set(css, { color: "blue" }, "mobile");
    css = set(css, { color: "blue" }, "tablet", B);
    css = set(css, { color: "blue" }, "tablet");
    const result = removeVid(css, A);
    expect(applyBackToFront(css, result.edits)).toBe(result.css);
    expect(result.css).toBe(
      `.virta-${B} {\n  color: red;\n}\n\n@media (max-width: 768px) {\n  .virta-${B} {\n    color: blue;\n  }\n}\n`,
    );
    expect(removeVid(result.css, A).edits).toEqual([]);
  });
});

describe("ensureClass", () => {
  const cls = `virta-${A}`;
  it.each([
    [`<div data-vid="${A}">x</div>`, `<div data-vid="${A}" class="${cls}">x</div>`],
    [
      `<div class="card big" data-vid="${A}">x</div>`,
      `<div class="card big ${cls}" data-vid="${A}">x</div>`,
    ],
    [`<div class='a ' data-vid="${A}">`, `<div class='a ${cls}' data-vid="${A}">`],
    [`<div class="" data-vid="${A}">`, `<div class="${cls}" data-vid="${A}">`],
    [`<div class=a data-vid=${A}>`, `<div class="a ${cls}" data-vid=${A}>`],
    [`<div class data-vid="${A}">`, `<div class="${cls}" data-vid="${A}">`],
    [`<img data-vid="${A}" src=x/>`, `<img data-vid="${A}" src=x/ class="${cls}">`],
    [`<br data-vid="${A}"/>`, `<br data-vid="${A}" class="${cls}"/>`],
  ])("%s", (html, expected) => {
    const once = ensureClass(html, A);
    expect(once.html).toBe(expected);
    expect(applyEdits(html, once.edits)).toBe(expected);
    expect(ensureClass(once.html, A).edits).toEqual([]);
  });

  it("only touches the element's start tag", () => {
    const html = `<p class="t">a</p>\n<section data-vid="${B}">\n  <h1 class="title"   data-vid="${A}">Hi</h1>\n</section>`;
    const { edits } = ensureClass(html, A);
    expect(edits).toHaveLength(1);
    expect(edits[0]!.deleteCount).toBe(0);
    expect(html.slice(0, edits[0]!.index)).toBe(
      `<p class="t">a</p>\n<section data-vid="${B}">\n  <h1 class="title`,
    );
  });

  it("fails on unknown, duplicate and invalid vids", () => {
    expect(errorCode(() => ensureClass("<p>x</p>", A))).toBe("unknown-vid");
    expect(errorCode(() => ensureClass(`<p data-vid="${A}"></p><i data-vid="${A}"></i>`, A))).toBe(
      "duplicate-vid",
    );
    expect(errorCode(() => ensureClass("<p>x</p>", "BAD"))).toBe("invalid-vid");
  });
});

describe("properties", () => {
  const vid = fc.constantFrom(A, B, "cccccccc");
  const breakpoint = fc.constantFrom("desktop", "tablet", "mobile", "wide");
  const prop = fc.constantFrom("color", "gap", "display", "padding", "--x", "margin-top");
  const value = fc.constantFrom(
    "red",
    "8px",
    "calc(1px + 2%)",
    '"a;b"',
    "var(--t)",
    "0 !important",
    '"😀é"',
  );
  const decls = fc.dictionary(prop, fc.option(value, { nil: null }), { maxKeys: 4 });
  const write = fc.record({ vid, breakpoint, decls });
  const prefix = fc.constantFrom(
    "",
    "/* hand */\n.card { color: red }\n",
    "a{b:c}",
    "\uFEFF",
    "\uFEFF.a{b:c}\r\n",
    '/* 😀 */\r\n.card {\r\n  content: "😀";\r\n}\r\n',
  );

  /** Base rules precede every media block, and media blocks follow the cascade order. */
  function expectCascadeOrder(css: string): void {
    const nodes = parse(css).nodes;
    const media = nodes.flatMap((node, index) => {
      const condition = node.type === "atrule" ? parseMediaParams(node.params) : null;
      return condition ? [{ index, condition }] : [];
    });
    const firstMedia = media[0]?.index ?? Infinity;
    nodes.forEach((node, index) => {
      if (node.type === "rule" && /^\.virta-[0-9a-z]{8}$/.test(node.selector)) {
        expect(index).toBeLessThan(firstMedia);
      }
    });
    const rank = ({ feature, width }: { feature: string; width: number }) =>
      feature === "min-width" ? width : 1e6 - width;
    const ranks = media.map((m) => rank(m.condition));
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    expect(new Set(ranks).size).toBe(ranks.length);
  }

  it("round trips, is idempotent and never touches other elements or hand-written rules", () => {
    fc.assert(
      fc.property(prefix, fc.array(write, { maxLength: 8 }), write, (start, history, last) => {
        let css: string = start;
        for (const step of history) css = setDeclarations(css, step, BREAKPOINTS).css;
        const others = (["desktop", "tablet", "mobile", "wide"] as const).flatMap((bp) =>
          [A, B, "cccccccc"].map(
            (v) => [bp, v, readDeclarations(css, v, bp, BREAKPOINTS)] as const,
          ),
        );
        const result = setDeclarations(css, last, BREAKPOINTS);
        expect(applyBackToFront(css, result.edits)).toBe(result.css);

        const expected = { ...readDeclarations(css, last.vid, last.breakpoint, BREAKPOINTS) };
        for (const [key, v] of Object.entries(last.decls)) {
          if (v === null) delete expected[key];
          else expected[key] = v;
        }
        expect(readDeclarations(result.css, last.vid, last.breakpoint, BREAKPOINTS)).toEqual(
          expected,
        );
        for (const [bp, v, before] of others) {
          if (bp === last.breakpoint && v === last.vid) continue;
          expect(readDeclarations(result.css, v, bp, BREAKPOINTS)).toEqual(before);
        }
        const kept = start.replace(/[\r\n]+$/, "");
        expect(result.css.startsWith(kept)).toBe(true);
        expect(setDeclarations(result.css, last, BREAKPOINTS).edits).toEqual([]);
        expectCascadeOrder(result.css);

        const removed = removeVid(result.css, last.vid);
        expect(removed.css.startsWith(kept)).toBe(true);
        expect(removed.css).not.toMatch(new RegExp(`\\.virta-${last.vid}\\s*\\{`));
      }),
      { numRuns: 300 },
    );
  });
});
