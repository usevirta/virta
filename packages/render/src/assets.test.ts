import { describe, expect, it } from "vitest";
import { rewriteCssAssets, rewriteSrcset, rewriteUrlValue } from "./assets";
import type { AssetResolver } from "./assets";

/** Fake resolver: ids map to signed URLs, aliases to their own path, `missing` is unknown. */
const resolve: AssetResolver = (reference) => {
  if (reference.kind === "alias") return `https://r.test/alias/${reference.alias}`;
  if (reference.id === "missing") return undefined;
  return `https://r.test/a/${reference.id}?sig=1&exp=2`;
};

describe("rewriteUrlValue", () => {
  it.each([
    ["asset://k3j9x2", "https://r.test/a/k3j9x2?sig=1&exp=2"],
    [" asset://k3j9x2\n", "https://r.test/a/k3j9x2?sig=1&exp=2"],
    ["asset://@logo", "https://r.test/alias/logo"],
    ["asset://icons#home", "https://r.test/a/icons?sig=1&exp=2#home"],
    ["asset://missing", "asset://missing"],
    ["https://example.com/asset://x", "https://example.com/asset://x"],
    ["asset://a b", "asset://a b"],
    ["asset://../x", "asset://../x"],
  ])("%s", (value, expected) => {
    expect(rewriteUrlValue(value, resolve)).toBe(expected);
  });
});

describe("rewriteSrcset", () => {
  it("rewrites candidate URLs and keeps descriptors and separators", () => {
    expect(rewriteSrcset("asset://a1 1x, asset://@b 2x,asset://c3", resolve)).toBe(
      "https://r.test/a/a1?sig=1&exp=2 1x, https://r.test/alias/b 2x,https://r.test/a/c3?sig=1&exp=2",
    );
  });

  it("handles commas glued to URLs and descriptors with parentheses", () => {
    expect(rewriteSrcset("asset://a1,, x.png 100w (a, b), asset://@b 2x", resolve)).toBe(
      "https://r.test/a/a1?sig=1&exp=2,, x.png 100w (a, b), https://r.test/alias/b 2x",
    );
  });
});

describe("rewriteCssAssets", () => {
  it("rewrites unquoted and quoted url() and bare strings", () => {
    const css = [
      ".a { background: url(asset://p0q8w1) no-repeat; }",
      '.b { background: URL( "asset://@hero" ); }',
      "@import 'asset://sheet1';",
      '.c { background-image: image-set("asset://x1" 1x, url(asset://x2) 2x); }',
    ].join("\n");
    expect(rewriteCssAssets(css, resolve)).toBe(
      [
        '.a { background: url("https://r.test/a/p0q8w1?sig=1&exp=2") no-repeat; }',
        '.b { background: URL( "https://r.test/alias/hero" ); }',
        '@import "https://r.test/a/sheet1?sig=1&exp=2";',
        '.c { background-image: image-set("https://r.test/a/x1?sig=1&exp=2" 1x, url("https://r.test/a/x2?sig=1&exp=2") 2x); }',
      ].join("\n"),
    );
  });

  it("ignores comments, other functions, partial strings and unknown assets", () => {
    const css = [
      "/* url(asset://c1) */",
      ".a { content: 'see asset://a1'; background: myurl(asset://a2); }",
      ".b { background: url(asset://missing); }",
      '.c { content: "\\"asset://a3"; }',
    ].join("\n");
    expect(rewriteCssAssets(css, resolve)).toBe(css);
  });

  it("escapes resolved URLs so they cannot leave the string or the style element", () => {
    const evil: AssetResolver = () => 'x") ; } </style><script>';
    expect(rewriteCssAssets(".a { background: url(asset://a1); }", evil)).toBe(
      '.a { background: url("x\\") ; } \\3c /style>\\3c script>"); }',
    );
  });

  it("stops safely at unterminated tokens", () => {
    expect(rewriteCssAssets(".a { background: url(asset://a1", resolve)).toBe(
      ".a { background: url(asset://a1",
    );
    expect(rewriteCssAssets('.a { content: "asset://a1', resolve)).toBe(
      '.a { content: "asset://a1',
    );
    expect(rewriteCssAssets("/* asset://a1", resolve)).toBe("/* asset://a1");
  });
});
