import { describe, expect, it } from "vitest";
import { describeFile, extensionOf, isRaster } from "./upload-files";

describe("upload files", () => {
  it("picks the kind and canonical type from the extension", () => {
    expect(describeFile("Hero.JPG")).toEqual({ kind: "image", mime: "image/jpeg" });
    expect(describeFile("logo.svg")).toEqual({ kind: "image", mime: "image/svg+xml" });
    expect(describeFile("Fraunces.woff2")).toEqual({ kind: "font", mime: "font/woff2" });
    expect(describeFile("widgets.mjs")).toEqual({ kind: "script", mime: "text/javascript" });
    expect(describeFile("theme.css")).toEqual({ kind: "style", mime: "text/css" });
    expect(describeFile("rates.json")).toEqual({ kind: "file", mime: "application/json" });
    expect(describeFile("notes.txt")).toBeNull();
    expect(describeFile("README")).toBeNull();
    expect(extensionOf("archive.tar.GZ")).toBe("gz");
  });

  it("tells raster images, which get variants, from SVG", () => {
    expect(isRaster("image/png")).toBe(true);
    expect(isRaster("image/svg+xml")).toBe(false);
    expect(isRaster("font/woff2")).toBe(false);
  });
});
