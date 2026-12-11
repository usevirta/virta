import { describe, expect, it } from "vitest";
import { spacingBands } from "./spacing-bands";

const RECT = { x: 100, y: 50, width: 200, height: 80 };

describe("spacingBands", () => {
  it("places padding inside the border and margin outside the border box", () => {
    const { padding, margin } = spacingBands(RECT, {
      "padding-top": "10px",
      "padding-right": "20px",
      "padding-bottom": "10px",
      "padding-left": "20px",
      "margin-top": "8px",
      "margin-right": "0px",
      "margin-bottom": "16px",
      "margin-left": "4px",
      "border-top-width": "1px",
      "border-right-width": "1px",
      "border-bottom-width": "1px",
      "border-left-width": "1px",
    });
    expect(padding).toEqual([
      { side: "top", x: 101, y: 51, width: 198, height: 10 },
      { side: "right", x: 279, y: 61, width: 20, height: 58 },
      { side: "bottom", x: 101, y: 119, width: 198, height: 10 },
      { side: "left", x: 101, y: 61, width: 20, height: 58 },
    ]);
    // No right margin band: it is zero.
    expect(margin).toEqual([
      { side: "top", x: 96, y: 42, width: 204, height: 8 },
      { side: "bottom", x: 96, y: 130, width: 204, height: 16 },
      { side: "left", x: 96, y: 50, width: 4, height: 80 },
    ]);
  });

  it("draws nothing for missing, auto or negative values", () => {
    expect(
      spacingBands(RECT, { "margin-top": "-12px", "margin-left": "auto", "padding-top": "0px" }),
    ).toEqual({ padding: [], margin: [] });
  });
});
