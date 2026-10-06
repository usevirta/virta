import { describe, expect, it } from "vitest";
import { htmlDiagnostics } from "./diagnostics";

describe("HTML parse diagnostics", () => {
  it("marks an unclosed tag at the line of its start tag", () => {
    const html = [
      "<main>",
      "  <section>",
      '    <div class="card">',
      "      <p>Hi</p>",
      "  </section>",
      "</main>",
    ].join("\n");
    const problems = htmlDiagnostics(html);
    expect(problems).toContainEqual({
      kind: "unclosed",
      subject: "div",
      startLine: 3,
      startColumn: 5,
      endLine: 3,
      endColumn: 23,
    });
    expect(problems.filter((problem) => problem.kind === "unclosed")).toHaveLength(1);
  });

  it("marks stray end tags and tokenizer errors", () => {
    const problems = htmlDiagnostics('<div>\n</span>\n</div>\n<p class="a"class="b">x</p>');
    expect(problems).toEqual([
      { kind: "stray", subject: "span", startLine: 2, startColumn: 1, endLine: 2, endColumn: 8 },
      expect.objectContaining({
        kind: "syntax",
        subject: "missing-whitespace-between-attributes",
        startLine: 4,
      }),
      expect.objectContaining({ kind: "syntax", subject: "duplicate-attribute", startLine: 4 }),
    ]);
  });

  it("accepts valid markup: void elements, optional end tags, SVG self-closing, templates", () => {
    const html = [
      '<img src="a.png" alt="">',
      "<ul><li>One<li>Two</ul>",
      "<p>Para",
      '<svg viewBox="0 0 1 1"><path d="M0 0"/></svg>',
      "<template><b>x</b></template>",
      '<v-button variant="primary">Go</v-button>',
      "<br>",
    ].join("\n");
    expect(htmlDiagnostics(html)).toEqual([]);
  });

  it("never throws on broken input", () => {
    for (const html of ["<", "</", "<div", '<a href="x>', "<<<>>>", "<table><div></table>", ""]) {
      expect(() => htmlDiagnostics(html)).not.toThrow();
    }
    expect(htmlDiagnostics('<a href="x>\n')).toContainEqual(
      expect.objectContaining({ kind: "syntax", subject: "eof-in-tag" }),
    );
  });
});
