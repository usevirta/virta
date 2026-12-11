import { describe, expect, it } from "vitest";
import {
  assetRefKey,
  collectAssetRefs,
  rewriteAssetRefs,
  rewriteCssAssets,
  rewriteSrcset,
  rewriteUrlValue,
} from "./assets";
import type { AssetResolver, AssetSources } from "./assets";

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

describe("collectAssetRefs and rewriteAssetRefs", () => {
  const html = [
    '<img src="asset://img1" srcset="asset://set1 1x, asset://@set2 2x" alt="asset://not-a-url">',
    '<a href=" asset://@doc ">doc</a>',
    '<video poster="asset://poster1"><source src="asset://video1"></video>',
    '<object data="asset://object1"></object>',
    '<div style="background: url(asset://inline1)"></div>',
    "<style>.hero { background-image: url('asset://@hero') }</style>",
    '<template><img src="asset://tpl1"></template>',
    '<svg><use xlink:href="asset://sprite#home"></use></svg>',
    "<p>asset://text-is-not-a-reference</p>",
  ].join("");
  const sources: AssetSources = {
    html,
    css: [
      '@import "asset://@theme"; .a { background: url( asset://css1 ) }',
      '.b { background-image: url("asset://@bg"), image-set("asset://set3" 1x) }',
    ],
    meta: {
      title: "asset://title-is-text",
      tags: [
        { name: "og:image", content: "asset://@og" },
        { name: "description", content: "asset://desc mixed with words" },
      ],
    },
  };
  const all = [
    "img1",
    "set1",
    "@set2",
    "@doc",
    "poster1",
    "video1",
    "object1",
    "inline1",
    "@hero",
    "tpl1",
    "sprite",
    "@theme",
    "css1",
    "@bg",
    "set3",
    "@og",
  ];

  it("collects every distinct reference in each listed position", () => {
    const collected = collectAssetRefs({ ...sources, css: [...sources.css!, "url(asset://img1)"] });
    expect(collected.map(assetRefKey).sort()).toEqual([...all].sort());
    expect(collected).toContainEqual({ kind: "alias", alias: "og" });
    expect(collected).toContainEqual({ kind: "id", id: "img1" });
  });

  it("rewrites every position and leaves the sources untouched", () => {
    const before = JSON.parse(JSON.stringify(sources)) as AssetSources;
    const urls = new Map(all.map((key) => [key, `https://r.test/${key.replace("@", "alias-")}`]));
    const { sources: out, unresolved } = rewriteAssetRefs(sources, urls);
    expect(sources).toEqual(before);
    expect(unresolved).toEqual([]);
    expect(out.html).toContain('src="https://r.test/img1"');
    expect(out.html).toContain('srcset="https://r.test/set1 1x, https://r.test/alias-set2 2x"');
    expect(out.html).toContain('alt="asset://not-a-url"');
    expect(out.html).toContain('href="https://r.test/alias-doc"');
    expect(out.html).toContain('poster="https://r.test/poster1"');
    expect(out.html).toContain('<source src="https://r.test/video1">');
    expect(out.html).toContain('data="https://r.test/object1"');
    expect(out.html).toContain('style="background: url(&quot;https://r.test/inline1&quot;)"');
    expect(out.html).toContain('background-image: url("https://r.test/alias-hero")');
    expect(out.html).toContain('<template><img src="https://r.test/tpl1"></template>');
    expect(out.html).toContain('xlink:href="https://r.test/sprite#home"');
    expect(out.html).toContain("<p>asset://text-is-not-a-reference</p>");
    expect(out.css).toEqual([
      '@import "https://r.test/alias-theme"; .a { background: url("https://r.test/css1") }',
      '.b { background-image: url("https://r.test/alias-bg"), image-set("https://r.test/set3" 1x) }',
    ]);
    expect(out.meta).toEqual({
      title: "asset://title-is-text",
      tags: [
        { name: "og:image", content: "https://r.test/alias-og" },
        { name: "description", content: "asset://desc mixed with words" },
      ],
    });
  });

  it("leaves unresolved references as written and reports each once", () => {
    const urls = new Map([["img1", "https://r.test/img1"]]);
    const { sources: out, unresolved } = rewriteAssetRefs(
      {
        html: '<img src="asset://img1"><img src="asset://gone"><img src="asset://gone">',
        css: ["a{background:url(asset://@missing)}"],
      },
      urls,
    );
    expect(out.html).toBe(
      '<img src="https://r.test/img1"><img src="asset://gone"><img src="asset://gone">',
    );
    expect(out.css).toEqual(["a{background:url(asset://@missing)}"]);
    expect(unresolved).toEqual([
      { kind: "id", id: "gone" },
      { kind: "alias", alias: "missing" },
    ]);
  });

  it("collects and rewrites component templates, slot defaults and CSS on copies", () => {
    const definition = {
      tag: "app-card",
      props: [],
      slots: [{ name: "icon", default: '<img src="asset://@icon">' }, { name: "body" }],
      template: '<img src="asset://tpl1"><slot name="icon"></slot>',
      css: ".card { background: url(asset://bg1) }",
    };
    const before = JSON.stringify(definition);
    expect(collectAssetRefs({ components: [definition] }).map(assetRefKey)).toEqual([
      "tpl1",
      "@icon",
      "bg1",
    ]);
    const urls = new Map([
      ["tpl1", "https://r.test/tpl1"],
      ["@icon", "https://r.test/icon"],
      ["bg1", "https://r.test/bg1"],
    ]);
    const { sources: out } = rewriteAssetRefs({ components: [definition] }, urls);
    expect(out.components).toEqual([
      {
        ...definition,
        template: '<img src="https://r.test/tpl1"><slot name="icon"></slot>',
        slots: [{ name: "icon", default: '<img src="https://r.test/icon">' }, { name: "body" }],
        css: '.card { background: url("https://r.test/bg1") }',
      },
    ]);
    expect(JSON.stringify(definition)).toBe(before);
  });

  it("only touches the parts given", () => {
    expect(rewriteAssetRefs({}, new Map())).toEqual({ sources: {}, unresolved: [] });
    expect(collectAssetRefs({ css: [] })).toEqual([]);
  });
});
