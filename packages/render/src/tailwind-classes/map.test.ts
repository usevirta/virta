import { describe, expect, it } from "vitest";
import {
  breakpointVariant,
  declarationsOf,
  decodeArbitrary,
  encodeArbitrary,
  parseClass,
  utilityFor,
} from "./map";

/** Every write reads back as the declaration it came from. */
function roundTrip(property: string, value: string, expected: string, read = value) {
  const utility = utilityFor(property, value);
  expect(utility).toBe(expected);
  expect(declarationsOf(utility)).toEqual({ [property]: read });
}

describe("tailwind mapping", () => {
  it("maps the Layout panel properties", () => {
    roundTrip("display", "flex", "flex");
    roundTrip("display", "grid", "grid");
    roundTrip("display", "none", "hidden");
    roundTrip("display", "block", "block");
    roundTrip("flex-direction", "column", "flex-col");
    roundTrip("flex-direction", "row", "flex-row");
    roundTrip("flex-wrap", "wrap", "flex-wrap");
    roundTrip("justify-content", "space-between", "justify-between");
    roundTrip("justify-content", "flex-start", "justify-start");
    roundTrip("justify-content", "start", "justify-start", "flex-start");
    roundTrip("align-items", "center", "items-center");
    roundTrip("align-items", "flex-end", "items-end");
    roundTrip("gap", "16px", "gap-4");
    roundTrip("row-gap", "8px", "gap-y-2");
    roundTrip("column-gap", "13px", "gap-x-[13px]");
    roundTrip("grid-template-columns", "repeat(3, minmax(0, 1fr))", "grid-cols-3");
    roundTrip("grid-template-rows", "100px 1fr", "grid-rows-[100px_1fr]");
  });

  it("maps the Size panel properties", () => {
    roundTrip("width", "320px", "w-80");
    roundTrip("width", "100%", "w-full");
    roundTrip("width", "fit-content", "w-fit");
    roundTrip("height", "auto", "h-auto");
    roundTrip("width", "50%", "w-[50%]");
    roundTrip("min-width", "0px", "min-w-0");
    roundTrip("max-width", "640px", "max-w-160");
    roundTrip("max-height", "none", "max-h-[none]");
    roundTrip("flex", "1", "flex-1");
    roundTrip("flex", "1 1 0%", "flex-1", "1");
    expect(declarationsOf("w-1/2")).toEqual({ width: "50%" });
    expect(declarationsOf("max-w-md")).toEqual({ "max-width": "var(--container-md)" });
  });

  it("maps the Spacing panel properties, negative margins included", () => {
    roundTrip("padding", "8px", "p-2");
    roundTrip("padding", "2px", "p-0.5");
    roundTrip("padding", "1px", "p-px");
    roundTrip("padding", "0px", "p-0");
    roundTrip("padding-top", "24px", "pt-6");
    roundTrip("padding-left", "13px", "pl-[13px]");
    roundTrip("padding", "8px 16px", "p-[8px_16px]");
    roundTrip("margin-bottom", "12px", "mb-3");
    roundTrip("margin-top", "-16px", "-mt-4");
    roundTrip("margin", "auto", "m-auto");
    roundTrip("margin-left", "-13px", "ml-[-13px]");
    expect(utilityFor("padding", "1rem")).toBe("p-4");
  });

  it("maps the Appearance panel properties", () => {
    roundTrip("background-color", "#fff", "bg-[#fff]");
    roundTrip("background-color", "var(--color-brand)", "bg-[color:var(--color-brand)]");
    roundTrip("background-color", "transparent", "bg-transparent");
    roundTrip("background-image", "url('asset://hero')", "bg-[url('asset://hero')]");
    roundTrip("background-image", "none", "bg-none");
    roundTrip("border-radius", "8px", "rounded-lg");
    roundTrip("border-radius", "4px", "rounded-sm");
    roundTrip("border-radius", "0px", "rounded-none");
    roundTrip("border-radius", "13px", "rounded-[13px]");
    roundTrip("border-radius", "var(--radius-md)", "rounded-[var(--radius-md)]");
    roundTrip("border-top-left-radius", "16px", "rounded-tl-2xl");
    roundTrip("border-width", "1px", "border");
    roundTrip("border-width", "2px", "border-2");
    roundTrip("border-left-width", "3px", "border-l-3");
    // A unitless variable bound as a length (`calc(var(--x) * 1px)`) is named a length too.
    roundTrip(
      "border-width",
      "calc(var(--stroke-1) * 1px)",
      "border-[length:calc(var(--stroke-1)_*_1px)]",
    );
    roundTrip("border-top-width", "var(--stroke-px)", "border-t-[length:var(--stroke-px)]");
    roundTrip("border-style", "dashed", "border-dashed");
    roundTrip("border-left-style", "dotted", "[border-left-style:dotted]");
    roundTrip("border-color", "#000", "border-[#000]");
    roundTrip("border-color", "var(--line)", "border-[color:var(--line)]");
    roundTrip("border-top-color", "red", "border-t-[color:red]");
    roundTrip("opacity", "0.5", "opacity-50");
    roundTrip("opacity", "0.975", "opacity-[0.975]");
    roundTrip(
      "box-shadow",
      "0px 2px 8px 0px rgba(0, 0, 0, 0.2)",
      "shadow-[0px_2px_8px_0px_rgba(0,0,0,0.2)]",
      "0px 2px 8px 0px rgba(0,0,0,0.2)",
    );
    roundTrip("box-shadow", "none", "shadow-none");
    expect(declarationsOf("rounded")).toEqual({ "border-radius": "4px" });
    expect(declarationsOf("border-t")).toEqual({ "border-top-width": "1px" });
    expect(declarationsOf("bg-red-500")).toEqual({ "background-color": "var(--color-red-500)" });
  });

  it("maps the Typography panel properties", () => {
    roundTrip(
      "font-family",
      '"Inter Tight", sans-serif',
      "font-[family-name:'Inter_Tight',sans-serif]",
      "'Inter Tight',sans-serif",
    );
    roundTrip("font-family", "var(--font-body)", "font-[family-name:var(--font-body)]");
    // Named sizes also set line-height: font sizes are always written as lengths.
    roundTrip("font-size", "16px", "text-[length:16px]");
    roundTrip("font-size", "17px", "text-[length:17px]");
    roundTrip("font-size", "var(--text-lg)", "text-[length:var(--text-lg)]");
    roundTrip("font-weight", "600", "font-semibold");
    roundTrip("font-weight", "var(--weight-bold)", "font-[number:var(--weight-bold)]");
    roundTrip("line-height", "1.5", "leading-normal");
    roundTrip("line-height", "24px", "leading-6");
    roundTrip("line-height", "1.4", "leading-[1.4]");
    roundTrip("letter-spacing", "0.5px", "tracking-[0.5px]");
    roundTrip("letter-spacing", "-0.025em", "tracking-tight");
    roundTrip("color", "#333", "text-[#333]");
    roundTrip("color", "var(--color-ink)", "text-[color:var(--color-ink)]");
    roundTrip("text-align", "center", "text-center");
    roundTrip("text-transform", "uppercase", "uppercase");
    roundTrip("text-transform", "none", "normal-case");
    roundTrip("text-decoration-line", "underline", "underline");
    roundTrip("text-decoration-line", "none", "no-underline");
    expect(utilityFor("letter-spacing", "0")).toBe("tracking-normal");
    // One prefix, several properties: the value decides.
    expect(declarationsOf("text-lg")).toEqual({ "font-size": "18px" });
    expect(declarationsOf("text-red-500")).toEqual({ color: "var(--color-red-500)" });
    expect(declarationsOf("text-[16px]")).toEqual({ "font-size": "16px" });
    expect(declarationsOf("text-[#333]")).toEqual({ color: "#333" });
  });

  it("writes anything else as an arbitrary property", () => {
    roundTrip("mix-blend-mode", "multiply", "[mix-blend-mode:multiply]");
    roundTrip("--card-gap", "12px", "[--card-gap:12px]");
    expect(declarationsOf("hover-card")).toBeNull();
    expect(declarationsOf("lead")).toBeNull();
  });

  it("splits variants and priority and escapes arbitrary values", () => {
    expect(parseClass("max-[390px]:p-4!")).toEqual({
      variant: "max-[390px]",
      base: "p-4",
      important: true,
    });
    expect(parseClass("!p-4")).toEqual({ variant: "", base: "p-4", important: true });
    expect(parseClass("hover:bg-[url(a:b)]")).toEqual({
      variant: "hover",
      base: "bg-[url(a:b)]",
      important: false,
    });
    expect(encodeArbitrary("a_b c")).toBe("a\\_b_c");
    expect(decodeArbitrary("a\\_b_c")).toBe("a_b c");
  });

  it("names the breakpoint variant after its media query", () => {
    expect(breakpointVariant(null)).toBe("");
    expect(breakpointVariant({ feature: "max-width", width: 390 })).toBe(
      "[@media(max-width:390px)]",
    );
    expect(breakpointVariant({ feature: "min-width", width: 1440 })).toBe("min-[1440px]");
  });
});
