import { describe, expect, it } from "vitest";
import { ManagedCssError } from "../managed-css";
import { applyTailwindDeclarations, readTailwindDeclarations } from "./apply";
import { tailwindTheme } from "./map";

const MOBILE = "[@media(max-width:390px)]";
const THEME = tailwindTheme(
  '@import "tailwindcss";\n@theme {\n  --color-brand: #5b3df5;\n  --text-hero: 64px;\n' +
    "  --text-hero--line-height: 1.1;\n  --spacing-gutter: 20px;\n}",
);

describe("applyTailwindDeclarations", () => {
  it("replaces the utility of the same property in place", () => {
    expect(applyTailwindDeclarations("card p-2 shadow", { padding: "16px" }, "")).toBe(
      "card p-4 shadow",
    );
    expect(applyTailwindDeclarations("text-sm text-[#333]", { "font-size": "18px" }, "")).toBe(
      "text-[length:18px] text-[#333]",
    );
    expect(applyTailwindDeclarations("flex flex-col", { "flex-direction": "row" }, "")).toBe(
      "flex flex-row",
    );
  });

  it("replaces utilities it cannot read: modifiers and names of the theme", () => {
    const fill = { "background-color": "#fff" };
    expect(applyTailwindDeclarations("bg-red-500/50", fill, "")).toBe("bg-[#fff]");
    expect(applyTailwindDeclarations("card bg-brand", fill, "")).toBe("card bg-[#fff]");
    expect(applyTailwindDeclarations("p-gutter", { padding: "8px" }, "")).toBe("p-2");
    expect(applyTailwindDeclarations("text-lg/7 text-white/80", { "font-size": "14px" }, "")).toBe(
      "text-[length:14px] text-white/80",
    );
    expect(applyTailwindDeclarations("text-lg/7 text-white/80", { color: "#111" }, "")).toBe(
      "text-lg/7 text-[#111]",
    );
    // `text-*` is a color or a size: the theme tells, the name's shape otherwise.
    expect(applyTailwindDeclarations("text-hero text-ink", { color: "#111" }, "", THEME)).toBe(
      "text-hero text-[#111]",
    );
    expect(
      applyTailwindDeclarations("text-hero text-ink", { "font-size": "20px" }, "", THEME),
    ).toBe("text-[length:20px] text-ink");
    expect(applyTailwindDeclarations("bg-gradient-to-r bg-cover bg-brand", fill, "")).toBe(
      "bg-gradient-to-r bg-cover bg-[#fff]",
    );
    // Sides of several longhands belong to their group: `border-x-*` is a width or a color.
    expect(
      applyTailwindDeclarations(
        "border-x-2 border-3 border-x-red-500",
        { "border-width": "1px" },
        "",
      ),
    ).toBe("border border-x-red-500");
    expect(
      applyTailwindDeclarations("border-x-red-500 border-2", { "border-color": "#000" }, ""),
    ).toBe("border-[#000] border-2");
    // A shadow color of the theme is not the shadow.
    expect(
      applyTailwindDeclarations("shadow-brand shadow-md", { "box-shadow": "none" }, "", THEME),
    ).toBe("shadow-brand shadow-none");
  });

  it("lets a shorthand replace its sides, and splits what a side covers in part", () => {
    expect(applyTailwindDeclarations("p-2 pt-6 px-1", { padding: "8px" }, "")).toBe("p-2");
    expect(applyTailwindDeclarations("p-2", { "padding-top": "24px" }, "")).toBe(
      "pt-6 pr-2 pb-2 pl-2",
    );
    expect(applyTailwindDeclarations("card px-4 py-2", { "padding-left": "8px" }, "")).toBe(
      "card pl-2 pr-4 py-2",
    );
    expect(applyTailwindDeclarations("gap-4", { "row-gap": "8px" }, "")).toBe("gap-y-2 gap-x-4");
    expect(
      applyTailwindDeclarations("rounded-lg rounded-tl-sm", { "border-radius": "0px" }, ""),
    ).toBe("rounded-none");
    expect(applyTailwindDeclarations("border border-t-4", { "border-width": "2px" }, "")).toBe(
      "border-2",
    );
    // A side another class sets stays with it: the split leaves that side out.
    expect(applyTailwindDeclarations("p-4 pt-0", { "padding-left": "8px" }, "")).toBe(
      "pl-2 pr-4 pb-4 pt-0",
    );
    expect(applyTailwindDeclarations("px-4 pl-0", { "padding-right": "8px" }, "")).toBe(
      "pr-2 pl-0",
    );
    expect(
      applyTailwindDeclarations(
        "rounded-lg rounded-t-none",
        { "border-bottom-left-radius": "2px" },
        "",
      ),
    ).toBe("rounded-bl-xs rounded-br-lg rounded-t-none");
    // An unknown value cannot be split: the class stays and the side is added after it.
    expect(applyTailwindDeclarations("p-gutter", { "padding-top": "4px" }, "")).toBe(
      "p-gutter pt-1",
    );
  });

  it("keeps unrelated classes, other variants and the managed class", () => {
    const classes = `card virta-ab12cd34 hover:p-8 ${MOBILE}:p-1 js-toggle p-2`;
    expect(applyTailwindDeclarations(classes, { padding: "16px", color: "#111" }, "")).toBe(
      `card virta-ab12cd34 hover:p-8 ${MOBILE}:p-1 js-toggle p-4 text-[#111]`,
    );
  });

  it("removes utilities for a null value, and leaves a shorthand it covers in part", () => {
    expect(applyTailwindDeclarations("card gap-4 gap-x-2", { gap: null }, "")).toBe("card");
    expect(applyTailwindDeclarations("p-2", { "padding-top": null }, "")).toBe("p-2");
  });

  it("writes the breakpoint variant, reading both spellings of it, and the priority", () => {
    expect(applyTailwindDeclarations(`p-2 ${MOBILE}:p-1`, { padding: "16px" }, MOBILE)).toBe(
      `p-2 ${MOBILE}:p-4`,
    );
    // `max-[390px]:` (Tailwind's own spelling) is replaced by the inclusive variant.
    expect(applyTailwindDeclarations("p-2 max-[390px]:p-1", { padding: "16px" }, MOBILE)).toBe(
      `p-2 ${MOBILE}:p-4`,
    );
    expect(applyTailwindDeclarations("p-2", { padding: "16px !important" }, "min-[1440px]")).toBe(
      "p-2 min-[1440px]:p-4!",
    );
    expect(applyTailwindDeclarations("p-2!", { padding: "4px !important" }, "")).toBe("p-1!");
  });

  it("refuses what the managed sheet refuses", () => {
    expect(() => applyTailwindDeclarations("", { padding: "1px; color: red" }, "")).toThrow(
      ManagedCssError,
    );
    expect(() => applyTailwindDeclarations("", { "pad ding": "1px" }, "")).toThrow(ManagedCssError);
  });
});

describe("readTailwindDeclarations", () => {
  it("reads the utilities of one variant, later classes winning", () => {
    const classes = `card virta-ab12cd34 p-2 pt-6 p-4 ${MOBILE}:p-1 text-lg! hover:bg-[#000]`;
    expect(readTailwindDeclarations(classes, "")).toEqual({
      padding: "16px",
      "padding-top": "24px",
      "font-size": "18px !important",
    });
    expect(readTailwindDeclarations(classes, MOBILE)).toEqual({ padding: "4px" });
    expect(
      readTailwindDeclarations("max-[390px]:p-1 [@media_(max-width:_390px)]:m-2", MOBILE),
    ).toEqual({ padding: "4px", margin: "8px" });
  });

  it("reads inline and block sides, line height modifiers and theme names", () => {
    expect(readTailwindDeclarations("px-4 my-2", "")).toEqual({
      "padding-left": "16px",
      "padding-right": "16px",
      "margin-top": "8px",
      "margin-bottom": "8px",
    });
    expect(readTailwindDeclarations("rounded-t-lg border-x-2", "")).toEqual({
      "border-top-left-radius": "8px",
      "border-top-right-radius": "8px",
      "border-left-width": "2px",
      "border-right-width": "2px",
    });
    expect(readTailwindDeclarations("text-lg/7", "")).toEqual({
      "font-size": "18px",
      "line-height": "28px",
    });
    expect(
      readTailwindDeclarations("bg-red-500/50 bg-brand text-hero p-gutter", "", THEME),
    ).toEqual({
      "background-color": "var(--color-brand)",
      "font-size": "var(--text-hero)",
      padding: "var(--spacing-gutter)",
    });
    // Without the theme the names are known to be set but not their values.
    expect(readTailwindDeclarations("bg-brand p-gutter", "")).toEqual({});
  });
});
