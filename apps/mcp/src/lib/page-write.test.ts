import { describe, expect, it } from "vitest";
import { applyUnifiedPatch, reconcilePageHtml, versionHash } from "./page-write";

describe("page source edits", () => {
  it("applies multiple hunks and preserves the final newline marker", () => {
    const patch =
      "--- old\n+++ new\n@@ -1 +1 @@\n-a\n+A\n@@ -3 +3,2 @@\n-c\n\\ No newline at end of file\n+C\n+d\n\\ No newline at end of file\n";
    expect(applyUnifiedPatch("a\nb\nc", patch)).toBe("A\nb\nC\nd");
    expect(applyUnifiedPatch("", "@@ -0,0 +1 @@\n+a\n")).toBe("a\n");
    expect(applyUnifiedPatch("a\n", "@@ -1 +0,0 @@\n-a\n")).toBe("");
  });
  it("refuses mismatched context, invalid offsets and incorrect hunk lengths", () => {
    expect(() => applyUnifiedPatch("a\n", "@@ -1 +1 @@\n-b\n+c")).toThrow("context");
    expect(() => applyUnifiedPatch("a\n", "@@ -2 +1 @@\n-a\n+c")).toThrow();
    expect(() => applyUnifiedPatch("a\n", "@@ -1 +1,2 @@\n-a\n+c")).toThrow("count");
  });
  it("preserves established vids and assigns a new vid to an introduced element", () => {
    const result = reconcilePageHtml(
      '<main data-vid="abcdefgh">Home</main>',
      '<main>Home</main><img data-vid="invented">',
    );
    expect(result.html).toMatch(
      /^<main data-vid="abcdefgh">Home<\/main><img data-vid="[0-9a-z]{8}">$/,
    );
    expect(result.html).not.toContain("invented");
    expect(result.unmatchedOldVids).toEqual([]);
  });
  it("hashes every source field independently of object key order", () => {
    const source = { html: "a", css: "bc", js: "", managedCss: "" };
    expect(versionHash(source)).not.toBe(versionHash({ ...source, html: "ab", css: "c" }));
    expect(versionHash(source)).toBe(versionHash({ js: "", managedCss: "", css: "bc", html: "a" }));
  });
});
