import { describe, expect, it } from "vitest";
import {
  cssString,
  escapeHtmlAttribute,
  escapeHtmlText,
  escapeScriptContent,
  escapeStyleContent,
} from "./escape";

/** Evaluates a JS expression; used to prove the escaping keeps literal values. */
function evaluate(expression: string): unknown {
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const program = new Function(`"use strict"; return (${expression});`) as () => unknown;
  return program();
}

describe("escapeScriptContent", () => {
  it("removes every </script and <!-- sequence, in any case", () => {
    const escaped = escapeScriptContent("a</script>b</SCRIPT >c</ScRiPt/d<!--e");
    expect(escaped).not.toMatch(/<\/script|<!--/i);
  });

  it.each([
    ['"</script><script>alert(1)</script>"', "</script><script>alert(1)</script>"],
    ["'<!--<script>'", "<!--<script>"],
    ["`</script>${1 + 1}`", "</script>2"],
    ['"\\</script>"', "</script>"],
    ['"\\\\</script>"', "\\</script>"],
    ['"\\\\\\</script>"', "\\</script>"],
  ])("keeps the value of the literal %s", (literal, value) => {
    expect(evaluate(escapeScriptContent(literal))).toBe(value);
  });

  it.each([
    ["/<\\/script>/", "x</script>"],
    ["/<!--/u", "<!--"],
    ["/[<]!--/", "<!--"],
    ["/\\<\\/script/", "</script"],
  ])("keeps the meaning of the regular expression %s", (literal, input) => {
    const regex = evaluate(escapeScriptContent(literal)) as RegExp;
    expect(regex.test(input)).toBe(true);
  });

  it("only changes comment text in comments", () => {
    const escaped = escapeScriptContent("// </script>\n/* <!-- */ return 1;");
    expect(escaped).toBe("// \\x3C/script>\n/* \\x3C!-- */ return 1;");
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    const program = new Function(escaped) as () => unknown;
    expect(program()).toBe(1);
  });

  it("leaves other code untouched", () => {
    const js = "if (a < script) { b = c <= d; } // <scrip";
    expect(escapeScriptContent(js)).toBe(js);
  });
});

describe("escapeStyleContent", () => {
  it("neutralizes </style in any case and keeps string values", () => {
    const escaped = escapeStyleContent('a::after { content: "</style><b>"; } /* </STYLE> */');
    expect(escaped).not.toMatch(/<\/style/i);
    expect(escaped).toBe('a::after { content: "\\3c/style><b>"; } /* \\3c/STYLE> */');
  });

  it("drops an escaping backslash instead of turning it into text", () => {
    expect(escapeStyleContent('"\\</style>"')).toBe('"\\3c/style>"');
    expect(escapeStyleContent('"\\\\</style>"')).toBe('"\\\\\\3c/style>"');
  });
});

describe("html escaping", () => {
  it("escapes text and attribute values", () => {
    expect(escapeHtmlText('a & <b> "c"')).toBe('a &amp; &lt;b&gt; "c"');
    expect(escapeHtmlAttribute('a & <b> "c"')).toBe("a &amp; &lt;b&gt; &quot;c&quot;");
  });
});

describe("cssString", () => {
  it("quotes and escapes", () => {
    expect(cssString('a"b\\c\n</style>')).toBe('"a\\"b\\\\c\\a \\3c /style>"');
  });
});
