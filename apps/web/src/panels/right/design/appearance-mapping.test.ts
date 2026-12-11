import { describe, expect, it } from "vitest";
import {
  borderDecls,
  colorToField,
  declaredBorder,
  fieldToImage,
  imageToField,
  opacityDecls,
  parseShadows,
  radiusDecls,
  readBorder,
  readOpacity,
  readRadius,
  safeSwatch,
  serializeShadows,
  shadowDecls,
} from "./appearance-mapping";

describe("appearance mapping", () => {
  it("serializes several shadows and parses them back, var() and color-mix() colors included", () => {
    const shadows = [
      { inset: false, x: "0px", y: "2px", blur: "8px", spread: "0px", color: "rgba(0, 0, 0, 0.2)" },
      { inset: true, x: "-1px", y: "1px", blur: "0px", spread: "2px", color: "#8C78FF" },
      { inset: false, x: "0px", y: "0px", blur: "1rem", spread: "0px", color: "var(--shadow)" },
      {
        inset: false,
        x: "0px",
        y: "1px",
        blur: "2px",
        spread: "0px",
        color: "color-mix(in srgb, var(--ink) 20%, transparent)",
      },
    ];
    const css = serializeShadows(shadows);
    expect(css).toBe(
      "0px 2px 8px 0px rgba(0, 0, 0, 0.2), inset -1px 1px 0px 2px #8C78FF, " +
        "0px 0px 1rem 0px var(--shadow), " +
        "0px 1px 2px 0px color-mix(in srgb, var(--ink) 20%, transparent)",
    );
    expect(parseShadows(css)).toEqual(shadows);
    // A var() color first, as the computed form puts it.
    expect(parseShadows("var(--shadow) 0 1px 2px")?.[0]?.color).toBe("var(--shadow)");
    // A var() between lengths, or last after fewer than four, could be a length: raw text.
    expect(parseShadows("0 2px var(--blur) red")).toBeNull();
    expect(parseShadows("0 2px var(--blur)")).toBeNull();
    expect(parseShadows("0 2px 4px var(--spread)")).toBeNull();
    expect(parseShadows("var(--fx-card)")).toBeNull();
  });

  it("parses the computed form, color first, and the short forms", () => {
    expect(
      parseShadows("rgba(0, 0, 0, 0.2) 0px 2px 8px 0px, rgb(255, 0, 0) 1px 1px 0px 0px inset"),
    ).toEqual([
      { inset: false, x: "0px", y: "2px", blur: "8px", spread: "0px", color: "rgba(0, 0, 0, 0.2)" },
      { inset: true, x: "1px", y: "1px", blur: "0px", spread: "0px", color: "rgb(255, 0, 0)" },
    ]);
    expect(parseShadows("2px 2px red")).toEqual([
      { inset: false, x: "2px", y: "2px", blur: "0px", spread: "0px", color: "red" },
    ]);
    expect(parseShadows("none")).toEqual([]);
    expect(parseShadows("var(--fx-card)")).toBeNull();
    expect(parseShadows("2px")).toBeNull();
  });

  it("writes none for no shadow, so a shadow from elsewhere does not come back", () => {
    expect(shadowDecls([], { "box-shadow": "0 1px red" })).toEqual({ "box-shadow": "none" });
    expect(shadowDecls([], {})).toEqual({ "box-shadow": "none" });
    // !important stays.
    const kept = parseShadows("0 1px 2px red !important") ?? [];
    expect(shadowDecls(kept, { "box-shadow": "0 1px 2px red !important" })).toEqual({
      "box-shadow": "0 1px 2px 0px red !important",
    });
  });

  it("maps background images to addresses and back", () => {
    expect(imageToField('url("asset://hero")')).toBe("asset://hero");
    expect(imageToField("url(https://x.test/a.png)")).toBe("https://x.test/a.png");
    expect(imageToField("none")).toBe("");
    expect(imageToField("linear-gradient(red, blue)")).toBe("linear-gradient(red, blue)");
    expect(fieldToImage("asset://hero")).toBe('url("asset://hero")');
    expect(fieldToImage('a"b')).toBe('url("a\\"b")');
    expect(imageToField(fieldToImage('a"b') ?? "")).toBe('a"b');
    expect(fieldToImage("linear-gradient(red, blue)")).toBe("linear-gradient(red, blue)");
    expect(fieldToImage(" ")).toBeNull();
    // Line breaks end a CSS string: they are dropped.
    expect(fieldToImage("a\rb\fc\nd")).toBe('url("abcd")');
  });

  it("reads and writes the border of all sides or one", () => {
    const computed = {
      "border-top-width": "1px",
      "border-top-style": "solid",
      "border-top-color": "rgb(0, 0, 0)",
      "border-left-width": "4px",
    };
    expect(readBorder("all", {}, computed)).toEqual({
      width: "1",
      style: "solid",
      color: "#000000",
    });
    expect(readBorder("left", { "border-width": "2px" }, computed).width).toBe("4");
    expect(borderDecls("all", "width", "2px")).toEqual({
      "border-width": "2px",
      "border-top-width": null,
      "border-right-width": null,
      "border-bottom-width": null,
      "border-left-width": null,
    });
    expect(borderDecls("bottom", "style", "dashed")).toEqual({ "border-bottom-style": "dashed" });
    // The same color on every side reads as the color of all sides.
    const bound = Object.fromEntries(
      ["top", "right", "bottom", "left"].map((side) => [`border-${side}-color`, "var(--line)"]),
    );
    expect(declaredBorder("all", "color", bound)).toBe("var(--line)");
    expect(
      declaredBorder("all", "color", { ...bound, "border-left-color": "red" }),
    ).toBeUndefined();
    expect(readBorder("all", bound, computed).color).toBe("var(--line)");
  });

  it("reads the radius per corner and writes the shorthand", () => {
    expect(readRadius({ "border-radius": "8px 4px" }, {})).toEqual({
      corners: ["8", "4", "8", "4"],
      linked: false,
    });
    expect(
      readRadius(
        {},
        {
          "border-top-left-radius": "6px",
          "border-top-right-radius": "6px",
          "border-bottom-right-radius": "6px",
          "border-bottom-left-radius": "6px",
        },
      ).linked,
    ).toBe(true);
    expect(readRadius({ "border-radius": "4px !important" }, {}).corners).toEqual([
      "4",
      "4",
      "4",
      "4",
    ]);
    expect(radiusDecls("12")).toMatchObject({
      "border-radius": "12px",
      "border-top-left-radius": null,
    });
  });

  it("maps opacity to a percentage and colors for display", () => {
    expect(readOpacity("0.5")).toBe(50);
    expect(readOpacity(undefined)).toBe(100);
    expect(readOpacity("40%")).toBe(40);
    expect(opacityDecls(35)).toEqual({ opacity: "0.35" });
    expect(colorToField("rgb(140, 120, 255)")).toBe("#8C78FF");
    expect(colorToField("rgba(0, 0, 0, 0)")).toBe("transparent");
    expect(colorToField("rgba(0, 0, 0, 0.5)")).toBe("rgba(0, 0, 0, 0.5)");
  });

  it("lets only plain colors through to a swatch", () => {
    expect(safeSwatch("rgb(1, 2, 3)")).toBe("rgb(1, 2, 3)");
    expect(safeSwatch("oklch(0.7 0.1 200 / 50%)")).toBe("oklch(0.7 0.1 200 / 50%)");
    expect(safeSwatch("url(https://x.test/p.png)")).toBe("transparent");
    expect(safeSwatch("red; background: url(x)")).toBe("transparent");
  });
});
