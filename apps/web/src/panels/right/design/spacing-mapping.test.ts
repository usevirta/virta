import { describe, expect, it } from "vitest";
import { expandBox, linkedDecls, readBox, sideDecls } from "./spacing-mapping";

const RENDERED = {
  "padding-top": "8px",
  "padding-right": "8px",
  "padding-bottom": "8px",
  "padding-left": "8px",
};

describe("spacing mapping", () => {
  it("expands 1 to 4 value shorthands, keeping functions whole", () => {
    expect(expandBox("8px")).toEqual(["8px", "8px", "8px", "8px"]);
    expect(expandBox("8px 16px")).toEqual(["8px", "16px", "8px", "16px"]);
    expect(expandBox("1px 2px 3px")).toEqual(["1px", "2px", "3px", "2px"]);
    expect(expandBox("var(--space-2) calc(1rem + 2px)")).toEqual([
      "var(--space-2)",
      "calc(1rem + 2px)",
      "var(--space-2)",
      "calc(1rem + 2px)",
    ]);
    expect(expandBox("")).toBeNull();
    // !important stays on every side.
    expect(expandBox("0 auto !important")).toEqual([
      "0 !important",
      "auto !important",
      "0 !important",
      "auto !important",
    ]);
    expect(expandBox("1px 2px 3px 4px 5px")).toBeNull();
  });

  it("reads declared sides over the shorthand over the rendered values", () => {
    expect(readBox("padding", {}, RENDERED)).toEqual({
      sides: ["8", "8", "8", "8"],
      linked: true,
    });
    expect(readBox("padding", { padding: "4px 12px", "padding-left": "2rem" }, RENDERED)).toEqual({
      sides: ["4", "12", "4", "2rem"],
      linked: false,
    });
  });

  it("writes the shorthand when linked and a longhand per side", () => {
    expect(linkedDecls("margin", "12")).toEqual({
      margin: "12px",
      "margin-top": null,
      "margin-right": null,
      "margin-bottom": null,
      "margin-left": null,
    });
    expect(sideDecls("padding", "left", "24", {}, RENDERED)).toEqual({ "padding-left": "24px" });
    // Padding cannot be negative; margin can.
    expect(sideDecls("padding", "left", "-4", {}, RENDERED)).toEqual({ "padding-left": "0px" });
    expect(linkedDecls("padding", "-2")).toMatchObject({ padding: "0px" });
    expect(sideDecls("margin", "top", "-4", {}, RENDERED)).toEqual({ "margin-top": "-4px" });
    // A declared shorthand is spelled out so the other sides keep their values.
    expect(sideDecls("padding", "top", "0", { padding: "4px 12px" }, RENDERED)).toEqual({
      padding: null,
      "padding-top": "0px",
      "padding-right": "12px",
      "padding-bottom": "4px",
      "padding-left": "12px",
    });
  });
});
