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
  it("only preloads the hero and reserves space for lazy images", () => {
    for (const [path, nodes] of documents) {
      const preloads = nodes.filter((el) => attr(el, "rel") === "preload");
      expect(preloads.map((el) => attr(el, "href"))).toEqual(
        path === "/" ? ["/dolomites.webp"] : [],
      );
      for (const image of nodes.filter((el) => el.tagName === "img")) {
        expect(attr(image, "loading")).toBe("lazy");
        expect(Number(attr(image, "width"))).toBeGreaterThan(0);
        expect(Number(attr(image, "height"))).toBeGreaterThan(0);
      }
    }
  });
  it("renders independent example controls with one initial choice per group", () => {
    const home = documents.get("/") ?? [];
    const groups = home.filter((el) => attr(el, "role") === "radiogroup");
    expect(groups.map((group) => attr(group, "aria-label"))).toEqual([
      "Prototype example",
      "Select an element",
      "Page source",
      "Components example",
      "Tokens and modes example",
      "Versions and visual snapshots example",
      "Export and Git sync example",
    ]);
    const names = groups.map((group) => {
      expect(attr(group, "aria-label")).toBeTruthy();
      const inputs = elements(group).filter((el) => attr(el, "type") === "radio");
      expect(inputs).toHaveLength(2);
      expect(inputs.filter((input) => attr(input, "checked") !== undefined)).toHaveLength(1);
      const names = inputs.map((el) => attr(el, "name"));
      expect(names[0]).toBeTruthy();
      expect(names[0]).toEqual(names[1]);
      return names[0];
    });
    expect(new Set(names).size).toBe(groups.length);
  });
  it("links canvas hotspots and code lines to the matching controls", () => {
    const home = documents.get("/") ?? [];
    const targets = home
      .filter((el) => el.tagName === "label" && attr(el, "for"))
      .map((el) => attr(el, "for"));
    for (const id of ["present-flow", "flow-canvas", "select-title", "select-action"]) {
      expect(targets).toContain(id);
      expect(home.some((el) => attr(el, "id") === id && attr(el, "type") === "radio")).toBe(true);
    }
  });
  it("starts with the adopted photo-led proposal and the Alto snapshot and export choices", () => {
    const home = documents.get("/") ?? [];
    const proposals = home.filter((el) => attr(el, "aria-label")?.includes(" proposal "));
    expect(proposals.map((el) => [attr(el, "aria-label"), attr(el, "aria-pressed")])).toEqual([
      ["Adopted proposal A", "true"],
      ["Adopt proposal B", "false"],
    ]);
    const choices = home.filter((el) => attr(el, "type") === "radio" && attr(el, "value"));
    expect(choices.map((el) => attr(el, "value"))).toEqual([
      "Canvas",
      "Present",
      "Solid",
      "Light",
      "Dark",
      "Light",
      "Menu open",
      "Itinerary expanded",
      "Download",
      "Commit",
    ]);
  });
  it("links each presented Alto page to its seeded destination and transition", () => {
    const home = documents.get("/") ?? [];
    const screens = home.filter((el) => attr(el, "data-screen"));
    expect(
      screens.map((screen) => {
        const action = elements(screen).find((el) => el.tagName === "button")!;
        return [
          attr(screen, "data-screen"),
          attr(action, "data-page"),
          attr(action, "data-transition"),
        ];
      }),
    ).toEqual([
      ["Destinations", "Trail detail", "slide-left"],
      ["Trail detail", "Booking", "slide-up"],
      ["Booking", "Trail detail", "slide-right"],
      ["Journal", "About", "dissolve"],
      ["About", "Destinations", "smart"],
    ]);
    const targets = screens.map((screen) => attr(screen, "data-screen"));
    for (const element of home.filter((el) => attr(el, "data-page")))
      expect(targets).toContain(attr(element, "data-page"));
  });
  it("keeps the home quick start in step with the self-host guide", () => {
    function commands(path: string) {
      return (documents.get(path) ?? [])
        .filter((el) => el.tagName === "pre")
        .flatMap((pre) =>
          elements(pre)
            .filter((el) => el.tagName === "code")
            .map((el) => el.childNodes.map((node) => ("value" in node ? node.value : "")).join("")),
        );
    }
    const guide = commands("/docs/self-host/");
    const start = guide.findIndex((text) => text.startsWith("docker compose up"));
    expect(start).toBeGreaterThan(-1);
    expect(commands("/")).toEqual([guide.slice(start, start + 2).join("\n")]);
  });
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
