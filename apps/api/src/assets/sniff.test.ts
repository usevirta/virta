import { describe, expect, it } from "vitest";
import { documentRoot, isSvgText, sniffMime } from "./sniff";

const bytes = (...parts: (string | number[])[]) =>
  Buffer.concat(
    parts.map((part) =>
      typeof part === "string" ? Buffer.from(part, "latin1") : Buffer.from(part),
    ),
  );

const ftyp = (major: string, ...compatible: string[]) => {
  const body = bytes("ftyp", major, [0, 0, 0, 0], ...compatible);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(body.length + 4);
  return Buffer.concat([size, body]);
};

/** sfnt header with `numTables` tables and consistent binary search fields, then one record. */
const sfnt = (version: string | number[], numTables: number) => {
  const header = Buffer.alloc(12);
  const entrySelector = Math.floor(Math.log2(numTables));
  const searchRange = 2 ** entrySelector * 16;
  header.writeUInt16BE(numTables, 4);
  header.writeUInt16BE(searchRange, 6);
  header.writeUInt16BE(entrySelector, 8);
  header.writeUInt16BE(numTables * 16 - searchRange, 10);
  bytes(version).copy(header, 0);
  return Buffer.concat([header, bytes("cmap", [0, 0, 0, 0, 0, 0, 0, 64, 0, 0, 0, 32])]);
};

/** WOFF/WOFF2 header declaring a file of `length` bytes. */
const woff = (signature: string, length: number) => {
  const header = Buffer.alloc(48);
  header.write(signature, 0, "latin1");
  header.write("OTTO", 4, "latin1");
  header.writeUInt32BE(length, 8);
  header.writeUInt16BE(12, 12);
  return header;
};

const sniff = (sample: Buffer, declared = "text/css", size = sample.length) =>
  sniffMime(sample, declared, size);

describe("sniffMime", () => {
  it("detects binary formats by their headers, whatever was declared", () => {
    const cases: [Buffer, string][] = [
      [bytes([0x89], "PNG\r\n\x1a\n", "rest"), "image/png"],
      [bytes([0xff, 0xd8, 0xff, 0xe0]), "image/jpeg"],
      [bytes("GIF89a..."), "image/gif"],
      [bytes("RIFF", [0, 0, 0, 0], "WEBPVP8 "), "image/webp"],
      [ftyp("avif", "mif1", "miaf"), "image/avif"],
      [ftyp("mif1", "avif"), "image/avif"],
      [ftyp("isom", "iso2", "mp41"), "video/mp4"],
      [bytes([0x1a, 0x45, 0xdf, 0xa3], "\x9fB\x86\x81\x01B\x82\x84webm"), "video/webm"],
      [woff("wOF2", 48), "font/woff2"],
      [woff("wOFF", 48), "font/woff"],
      [sfnt("OTTO", 10), "font/otf"],
      [sfnt([0, 1, 0, 0], 17), "font/ttf"],
      [sfnt("true", 9), "font/ttf"],
      [bytes("%PDF-1.7\n"), "application/pdf"],
    ];
    for (const [sample, mime] of cases) expect(sniff(sample)).toEqual({ mime });
  });

  it("needs a consistent font header, not just its four-byte signature", () => {
    // `true` is a complete JSON document.
    expect(sniff(bytes("true"), "application/json")).toEqual({ mime: "application/json" });
    expect(sniff(bytes("true\n"), "application/json")).toEqual({ mime: "application/json" });
    const broken = sfnt([0, 1, 0, 0], 17);
    broken.writeUInt16BE(0, 6);
    expect(sniff(broken)).toEqual({ mime: undefined });
    const empty = sfnt("OTTO", 1);
    empty.writeUInt16BE(0, 4);
    expect(sniff(empty)).toEqual({ mime: undefined });
    // A WOFF header must announce the real file length.
    expect(sniff(woff("wOFF", 48), "text/css", 1000)).toEqual({ mime: undefined });
  });

  it("detects SVG by its document element, even when declared as something else", () => {
    const svg = '<?xml version="1.0"?>\n<!-- logo -->\n<!DOCTYPE svg>\n<svg xmlns="x"/>';
    expect(sniff(Buffer.from(svg), "image/png")).toEqual({ mime: "image/svg+xml" });
    const bom = String.fromCharCode(0xfeff);
    expect(sniff(Buffer.from(`${bom}  <svg>`))).toEqual({ mime: "image/svg+xml" });
    expect(isSvgText("<html><svg></svg></html>")).toBe(false);
    expect(isSvgText("<svgx/>")).toBe(false);
  });

  it("asks for more bytes while the document element is not known yet", () => {
    const license = `<!-- ${"Licensed under the MIT license. ".repeat(400)} -->\n`;
    const svg = Buffer.from(`${license}<svg xmlns="http://www.w3.org/2000/svg"/>`);
    expect(svg.length).toBeGreaterThan(4096);
    expect(sniff(svg.subarray(0, 4096), "text/css", svg.length)).toEqual({ incomplete: true });
    expect(sniff(svg, "text/css")).toEqual({ mime: "image/svg+xml" });
    expect(documentRoot("<s")).toBe("undetermined");
    expect(documentRoot("  ")).toBe("undetermined");
    // The whole file ends inside the prolog: refused, not taken for the declared text type.
    expect(sniff(Buffer.from("<!-- unterminated"))).toEqual({ mime: undefined });
  });

  it("keeps a declared text type for plain text only", () => {
    expect(sniff(Buffer.from("body { color: red }"))).toEqual({ mime: "text/css" });
    expect(sniff(Buffer.from('{"a":1}'), "application/json")).toEqual({
      mime: "application/json",
    });
    expect(sniff(Buffer.from("plain text"), "image/png")).toEqual({ mime: undefined });
    expect(sniff(bytes([0x00, 0x13, 0x37]))).toEqual({ mime: undefined });
    expect(sniff(bytes([0xc3, 0x28]))).toEqual({ mime: undefined });
  });

  it("tolerates a multi-byte character cut by the sample end", () => {
    const css = Buffer.from("a { content: '€' }");
    expect(sniff(css.subarray(0, 15), "text/css", css.length)).toEqual({ mime: "text/css" });
  });
});
