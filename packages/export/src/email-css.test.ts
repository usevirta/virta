import { parseFragment } from "parse5";
import { expect, it, vi } from "vitest";
import { inlineStyles } from "./email-css";

it("orders layers across stylesheets before specificity and source order", () => {
  const [p] = parseFragment('<p class="big"></p>').childNodes;
  if (!p || !("tagName" in p)) throw new Error("Missing paragraph");
  const warn = vi.fn();
  const styles = inlineStyles(
    [p],
    [
      "@layer base, theme; p { color: red } @layer theme { p { margin: 1px; margin: 2px } }",
      "@layer base { .big { margin: 0; color: blue } } @layer theme { .big { color: green } }",
    ],
    warn,
  );
  expect(styles.get(p)).toBe("margin: 2px; color: red;");
  expect(warn).not.toHaveBeenCalled();
});

it("ignores malformed inline declarations", () => {
  const [span] = parseFragment('<span style="broken"></span>').childNodes;
  if (!span || !("tagName" in span)) throw new Error("Missing span");
  const warn = vi.fn();
  const styles = inlineStyles([span], ["span { color: red }"], warn);
  expect(styles.get(span)).toBe("color: red;");
  expect(warn).toHaveBeenCalledWith("invalid-css", expect.any(String));
});

it("tries outer ancestors when the nearest match fails its child constraint", () => {
  const fragment = parseFragment("<section><div><div><span>Hello</span></div></div></section>");
  let span = fragment.childNodes[0]!;
  while ("tagName" in span && span.tagName !== "span") span = span.childNodes[0]!;
  if (!("tagName" in span)) throw new Error("Missing span");
  const styles = inlineStyles(
    [span],
    ["section > div span { color: red } section > div > span { color: blue }"],
    vi.fn(),
  );
  expect(styles.get(span)).toBe("color: red;");
});
