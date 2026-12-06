import { describe, expect, it } from "vitest";
import { vidAtOffset, vidRange, vidTags } from "./selection-sync";

const HTML = [
  '<main data-vid="main0001">',
  '  <section data-vid="sect0001">',
  '    <h1 data-vid="titl0001">Plans</h1>',
  '    <p data-vid="para0001">Pick <b data-vid="bold0001">one</b> plan',
  "    <span>no vid yet</span></p>",
  "  </section>",
  '  <img data-vid="imag0001" alt="">',
  "</main>",
].join("\n");

const offsetOf = (needle: string, shift = 0) => HTML.indexOf(needle) + shift;

describe("vid → range", () => {
  const tags = vidTags(HTML);

  it("finds the opening tag of each element", () => {
    const title = vidRange(tags, "titl0001");
    expect(title).not.toBeNull();
    expect(HTML.slice(title!.start, title!.end)).toBe('<h1 data-vid="titl0001">');
    expect(title!.tag).toBe("h1");
    expect(HTML.slice(title!.start, title!.elementEnd)).toBe('<h1 data-vid="titl0001">Plans</h1>');
  });

  it("finds nested elements and void elements", () => {
    const bold = vidRange(tags, "bold0001");
    expect(HTML.slice(bold!.start, bold!.end)).toBe('<b data-vid="bold0001">');
    const image = vidRange(tags, "imag0001");
    expect(image!.elementEnd).toBe(image!.end);
  });

  it("returns null for an unknown vid and skips elements without one", () => {
    expect(vidRange(tags, "zzzz0000")).toBeNull();
    expect(tags.map((tag) => tag.tag)).toEqual(["main", "section", "h1", "p", "b", "img"]);
  });

  it("returns the first element when markup repeats a vid", () => {
    const repeated = vidTags('<i data-vid="same0001">a</i><i data-vid="same0001">b</i>');
    expect(vidRange(repeated, "same0001")!.start).toBe(0);
  });
});

describe("offset → vid", () => {
  const tags = vidTags(HTML);
  const at = (offset: number) => vidAtOffset(tags, offset)?.vid ?? null;

  it("resolves offsets inside an opening tag", () => {
    expect(at(offsetOf("<h1", 1))).toBe("titl0001");
    expect(at(offsetOf('data-vid="sect0001"'))).toBe("sect0001");
  });

  it("returns the innermost element for nested content", () => {
    expect(at(offsetOf("Plans", 2))).toBe("titl0001");
    expect(at(offsetOf(">one<", 2))).toBe("bold0001");
    expect(at(offsetOf("Pick"))).toBe("para0001");
    // An element without a vid belongs to its nearest ancestor with one.
    expect(at(offsetOf("no vid yet"))).toBe("para0001");
  });

  it("resolves end tags and the gaps between children to the enclosing element", () => {
    expect(at(offsetOf("</h1>", 2))).toBe("titl0001");
    expect(at(offsetOf("  </section>", 1))).toBe("sect0001");
    expect(at(offsetOf("</main>", 2))).toBe("main0001");
  });

  it("prefers the later sibling at a shared boundary", () => {
    const siblings = vidTags('<i data-vid="left0001">a</i><i data-vid="rigt0001">b</i>');
    const boundary = '<i data-vid="left0001">a</i>'.length;
    expect(vidAtOffset(siblings, boundary)?.vid).toBe("rigt0001");
  });

  it("returns null outside every element with a vid", () => {
    const loose = vidTags('text <p data-vid="para0002">x</p> tail');
    expect(vidAtOffset(loose, 1)).toBeNull();
    expect(vidAtOffset(loose, loose[0]!.elementEnd + 2)).toBeNull();
  });
});

describe("comments and self-closing elements", () => {
  const html = [
    '<main data-vid="main0001">',
    '  <!-- <p data-vid="gone0001">commented out</p> -->',
    '  <svg data-vid="svg00001"><path data-vid="path0001" d="M0 0"/><circle r="1"/></svg>',
    '  <br data-vid="brk00001"/>',
    '  <p data-vid="para0001">after</p>',
    "</main>",
  ].join("\n");
  const tags = vidTags(html);
  const at = (needle: string, shift = 0) =>
    vidAtOffset(tags, html.indexOf(needle) + shift)?.vid ?? null;

  it("skips elements inside comments, which belong to the enclosing element", () => {
    expect(vidRange(tags, "gone0001")).toBeNull();
    expect(at("commented out")).toBe("main0001");
  });

  it("ends self-closing elements at their own tag", () => {
    const path = vidRange(tags, "path0001")!;
    expect(html.slice(path.start, path.elementEnd)).toBe('<path data-vid="path0001" d="M0 0"/>');
    expect(at("<circle", 2)).toBe("svg00001");
    const br = vidRange(tags, "brk00001")!;
    expect(br.elementEnd).toBe(br.end);
    expect(at('<p data-vid="para0001"', 1)).toBe("para0001");
  });
});
