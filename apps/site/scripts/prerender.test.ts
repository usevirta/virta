import { readFileSync } from "node:fs";
import { parse, type DefaultTreeAdapterTypes } from "parse5";
import { describe, expect, it } from "vitest";
import { SITE_URL } from "../src/config";
import { pages, renderPage, robots, sitemap } from "../src/render";

type Element = DefaultTreeAdapterTypes.Element;
function elements(node: DefaultTreeAdapterTypes.Node): Element[] {
  return [
    ...("tagName" in node ? [node] : []),
    ...("childNodes" in node ? node.childNodes.flatMap(elements) : []),
  ];
}
function attr(el: Element, name: string) {
  return el.attrs.find((item) => item.name === name)?.value;
}
const template = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const documents = new Map(
  pages.map((page) => [page.path, elements(parse(renderPage(page, template)))]),
);

describe("prerender", () => {
  it("includes the overview and every guide exactly once", () => {
    expect([...documents.keys()].sort()).toEqual([
      "/",
      "/docs/",
      "/docs/core-concepts/",
      "/docs/export-and-git/",
      "/docs/mcp/",
      "/docs/self-host/",
      "/docs/shortcuts/",
    ]);
    expect(documents.size).toBe(pages.length);
    expect(robots).toContain(`Sitemap: ${SITE_URL}/sitemap.xml`);
    for (const page of pages) expect(sitemap()).toContain(`<loc>${SITE_URL}${page.path}</loc>`);
  });
  for (const page of pages) {
    const nodes = documents.get(page.path) ?? [];
    it(`renders content and search metadata at ${page.path}`, () => {
      const title = page.path === "/" ? page.title : page.title + " · Virta Docs";
      expect(nodes.filter((el) => el.tagName === "title")).toMatchObject([
        { childNodes: [{ value: title }] },
      ]);
      expect(nodes.filter((el) => el.tagName === "h1")).toHaveLength(1);
      expect(nodes.filter((el) => el.tagName === "main")).toHaveLength(1);
      const urls = nodes
        .filter((el) => attr(el, "rel") === "canonical")
        .map((el) => attr(el, "href"));
      expect(urls).toEqual([SITE_URL + page.path]);
      const meta = Object.fromEntries(
        nodes
          .filter((el) => el.tagName === "meta")
          .map(
            (el) => [attr(el, "property") ?? attr(el, "name") ?? "", attr(el, "content")] as const,
          ),
      );
      expect(meta).toMatchObject({
        description: page.description,
        "og:title": title,
        "og:description": page.description,
        "og:url": urls[0],
        "og:type": page.path === "/" ? "website" : "article",
        "og:image": SITE_URL + "/icon-512.png",
      });
    });
    it(`resolves links and navigation targets at ${page.path}`, () => {
      const ids = nodes.flatMap((node) => attr(node, "id") ?? []);
      expect(new Set(ids).size).toBe(ids.length);
      for (const node of nodes) {
        const controls = attr(node, "aria-controls");
        if (controls) expect(ids).toContain(controls);
        if (node.tagName !== "a") continue;
        const href = attr(node, "href");
        expect(href).toBeTruthy();
        const target = new URL(href ?? "", SITE_URL + page.path);
        if (target.origin !== SITE_URL) continue;
        const linked = documents.get(target.pathname);
        expect(linked, href).toBeDefined();
        if (target.hash)
          expect(
            linked?.some((el) => attr(el, "id") === target.hash.slice(1)),
            href,
          ).toBe(true);
      }
    });
  }
});
