import { describe, expect, it } from "vitest";
import {
  fieldToLineHeight,
  letterSpacingToField,
  lineHeightToField,
  readTextAlign,
} from "./typography-mapping";

describe("typography mapping", () => {
  it("accepts unitless and px line heights", () => {
    expect(fieldToLineHeight("1.5")).toBe("1.5");
    expect(fieldToLineHeight(" 1.50 ")).toBe("1.5");
    expect(fieldToLineHeight("24px")).toBe("24px");
    expect(fieldToLineHeight("1.2em")).toBe("1.2em");
    expect(fieldToLineHeight("normal")).toBe("normal");
    expect(fieldToLineHeight("")).toBeNull();
    // A length keeps its unit in the field, so it is not read back as a multiplier.
    expect(lineHeightToField("24px")).toBe("24px");
    expect(fieldToLineHeight(lineHeightToField("24px"))).toBe("24px");
    expect(lineHeightToField("1.5")).toBe("1.5");
  });

  it("reads letter spacing and alignment", () => {
    expect(letterSpacingToField("normal")).toBe("0");
    expect(letterSpacingToField("0.5px")).toBe("0.5");
    expect(letterSpacingToField("0.02em")).toBe("0.02em");
    expect(readTextAlign("start")).toBe("left");
    expect(readTextAlign("end")).toBe("right");
    expect(readTextAlign("justify")).toBe("justify");
    expect(readTextAlign("-webkit-center")).toBeNull();
  });
});
