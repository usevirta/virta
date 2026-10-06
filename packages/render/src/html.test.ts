import { describe, expect, it } from "vitest";
import { rewriteHtml } from "./html";
import type { AssetResolver } from "./assets";

const resolve: AssetResolver = (reference) =>
  reference.kind === "id" ? `https://r.test/a/${reference.id}?s=1&e=2` : undefined;

describe("rewriteHtml: vid stripping", () => {
  it.each([
    ['<div data-vid="a1b2c3d4" class="x">hi</div>', '<div class="x">hi</div>'],
    ["<p class=x data-vid=a1b2c3d4>t</p>", "<p class=x>t</p>"],
    ['<img DATA-VID="a1b2c3d4"/>', "<img/>"],
    ['<a data-vid="a1b2c3d4"href="/x">l</a>', '<a href="/x">l</a>'],
    ['<b x="1"data-vid="a1b2c3d4">t</b>', '<b x="1">t</b>'],
    ["<i data-vid>t</i>", "<i>t</i>"],
    [
      '<svg data-vid="aaaaaaaa"><circle data-vid="bbbbbbbb" r="1"/></svg>',
      '<svg><circle r="1"/></svg>',
    ],
    [
      '<template><span data-vid="cccccccc">x</span></template>',
      "<template><span>x</span></template>",
    ],
    ['<u data-vid="a" data-vid="b">t</u>', "<u>t</u>"],
  ])("%s", (html, expected) => {
    expect(rewriteHtml(html, { stripVids: true })).toBe(expected);
  });

  it("leaves text, comments, scripts and other attributes untouched", () => {
    const html =
      '<p title="data-vid=\'x\'">data-vid="y"</p><!-- <a data-vid="z"> --><script>"<a data-vid=1>"</script>';
    expect(rewriteHtml(html, { stripVids: true })).toBe(html);
  });

  it("leaves a start tag it cannot re-tokenize exactly as written", () => {
    const html = '<div data-vid="a1b2c3d4" title="unterminated>';
    expect(rewriteHtml(html, { stripVids: true })).toBe(html);
  });

  it("returns the source when there is nothing to do", () => {
    const html = '<div data-vid="a1b2c3d4">';
    expect(rewriteHtml(html, { stripVids: false })).toBe(html);
  });
});

describe("rewriteHtml: asset references", () => {
  it("rewrites URL attributes, srcset, style attributes and style elements", () => {
    const html = [
      '<img src="asset://img001" srcset="asset://img001 1x, asset://img002 2x" alt="asset://img003">',
      "<video poster=asset://pst001 src='asset://vid001'></video>",
      '<a href=" asset://doc001 ">d</a><object data="asset://obj001"></object>',
      '<svg><use xlink:href="asset://spr001#home"/><image href="asset://spr002"/></svg>',
      '<div style="background: url(asset://bg0001)"></div>',
      "<style>.h { background: url(asset://bg0002); }</style>",
      '<template><img src="asset://tpl001"></template>',
      '<img src="asset://@alias">',
    ].join("");
    expect(rewriteHtml(html, { stripVids: false, resolveAsset: resolve })).toBe(
      [
        '<img src="https://r.test/a/img001?s=1&amp;e=2" srcset="https://r.test/a/img001?s=1&amp;e=2 1x, https://r.test/a/img002?s=1&amp;e=2 2x" alt="asset://img003">',
        '<video poster="https://r.test/a/pst001?s=1&amp;e=2" src="https://r.test/a/vid001?s=1&amp;e=2"></video>',
        '<a href="https://r.test/a/doc001?s=1&amp;e=2">d</a><object data="https://r.test/a/obj001?s=1&amp;e=2"></object>',
        '<svg><use xlink:href="https://r.test/a/spr001?s=1&amp;e=2#home"/><image href="https://r.test/a/spr002?s=1&amp;e=2"/></svg>',
        '<div style="background: url(&quot;https://r.test/a/bg0001?s=1&amp;e=2&quot;)"></div>',
        '<style>.h { background: url("https://r.test/a/bg0002?s=1&e=2"); }</style>',
        '<template><img src="https://r.test/a/tpl001?s=1&amp;e=2"></template>',
        '<img src="asset://@alias">',
      ].join(""),
    );
  });

  it("decodes character references before matching", () => {
    expect(
      rewriteHtml('<img src="asset&#58;//img001">', { stripVids: false, resolveAsset: resolve }),
    ).toBe('<img src="https://r.test/a/img001?s=1&amp;e=2">');
  });

  it("escapes resolved URLs so they cannot leave the attribute", () => {
    const evil: AssetResolver = () => '"><script>alert(1)</script>';
    expect(
      rewriteHtml('<img src="asset://img001">', { stripVids: false, resolveAsset: evil }),
    ).toBe('<img src="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;">');
  });

  it("strips vids and rewrites assets in one pass", () => {
    expect(
      rewriteHtml('<img data-vid="a1b2c3d4" src="asset://img001">', {
        stripVids: true,
        resolveAsset: resolve,
      }),
    ).toBe('<img src="https://r.test/a/img001?s=1&amp;e=2">');
  });
});
