import { newId, type TokenSet } from "@virta/schema";
import { describe, expect, it } from "vitest";
import { generateStylesCss } from "./styles";
import { buildCollection, emptyTokenSet, tokenSetOf } from "./test-utils";

const styleId = () => newId<"StyleId">();

function withStyles(base: TokenSet, patch: Partial<TokenSet>): TokenSet {
  return { ...base, ...patch };
}

describe("text styles", () => {
  it("emits custom properties and a class for unbound fields", () => {
    const id = styleId();
    const set = withStyles(emptyTokenSet(), {
      textStyles: {
        [id]: {
          id,
          name: "Heading/Large",
          fontFamily: "Inter, sans-serif",
          fontWeight: 700,
          fontSize: 32,
          lineHeight: 1.2,
          letterSpacing: -0.5,
          textTransform: "uppercase",
        },
      },
    });
    const { css, issues } = generateStylesCss(set);
    expect(issues).toEqual([]);
    expect(css).toBe(
      [
        ":root {",
        "  --ts-heading-large-family: Inter, sans-serif;",
        "  --ts-heading-large-weight: 700;",
        "  --ts-heading-large-size: 32px;",
        "  --ts-heading-large-line-height: 1.2px;",
        "  --ts-heading-large-letter-spacing: -0.5px;",
        "  --ts-heading-large-transform: uppercase;",
        "}",
        ".ts-heading-large {",
        "  font-family: var(--ts-heading-large-family);",
        "  font-weight: var(--ts-heading-large-weight);",
        "  font-size: var(--ts-heading-large-size);",
        "  line-height: var(--ts-heading-large-line-height);",
        "  letter-spacing: var(--ts-heading-large-letter-spacing);",
        "  text-transform: var(--ts-heading-large-transform);",
        "}",
        "",
      ].join("\n"),
    );
  });

  it("keeps string line heights as written and omits an unset transform", () => {
    const id = styleId();
    const set = withStyles(emptyTokenSet(), {
      textStyles: {
        [id]: {
          id,
          name: "Body",
          fontFamily: "serif",
          fontWeight: 400,
          fontSize: 16,
          lineHeight: "1.5",
          letterSpacing: 0,
        },
      },
    });
    const { css } = generateStylesCss(set);
    expect(css).toContain("--ts-body-line-height: 1.5;");
    expect(css).not.toContain("transform");
  });

  it("emits var() for bound fields, scaling unitless number variables to px", () => {
    const { collection, vars } = buildCollection(
      "Type",
      ["Default"],
      [
        {
          name: "font/body",
          type: "string",
          values: { Default: "Inter" },
          scopes: ["font-family"],
        },
        { name: "weight/bold", type: "number", values: { Default: 700 }, scopes: ["font-weight"] },
        { name: "size/lg", type: "number", values: { Default: 20 }, scopes: ["size"] },
        { name: "raw/ls", type: "number", values: { Default: 1 } },
      ],
    );
    const id = styleId();
    const set = withStyles(tokenSetOf(collection), {
      textStyles: {
        [id]: {
          id,
          name: "Lead",
          fontFamily: { var: vars["font/body"]! },
          fontWeight: { var: vars["weight/bold"]! },
          fontSize: { var: vars["size/lg"]! },
          lineHeight: 1.4,
          letterSpacing: { var: vars["raw/ls"]! },
        },
      },
    });
    const { css, issues } = generateStylesCss(set);
    expect(issues).toEqual([]);
    expect(css).toContain("--ts-lead-family: var(--font-body);");
    expect(css).toContain("--ts-lead-weight: var(--weight-bold);");
    expect(css).toContain("--ts-lead-size: var(--size-lg);");
    expect(css).toContain("--ts-lead-letter-spacing: calc(var(--raw-ls) * 1px);");
  });

  it("reports a binding to a missing variable and leaves the property out", () => {
    const id = styleId();
    const set = withStyles(emptyTokenSet(), {
      textStyles: {
        [id]: {
          id,
          name: "Broken",
          fontFamily: { var: "missingvar01" as never },
          fontWeight: 400,
          fontSize: 12,
          lineHeight: 1,
          letterSpacing: 0,
        },
      },
    });
    const { css, issues } = generateStylesCss(set);
    expect(issues).toEqual([
      { code: "missing_variable", owner: id, field: "fontFamily", variable: "missingvar01" },
    ]);
    expect(css).not.toContain("family");
  });
});

describe("effect styles", () => {
  it("emits box-shadow lists for drop and inner shadows", () => {
    const id = styleId();
    const set = withStyles(emptyTokenSet(), {
      effectStyles: {
        [id]: {
          id,
          name: "Elevation/1",
          effects: [
            { type: "drop-shadow", x: 0, y: 2, blur: 4, spread: 0, color: "rgba(0,0,0,.2)" },
            { type: "inner-shadow", x: 1, y: 1, blur: 0, spread: 1, color: "#fff" },
          ],
        },
      },
    });
    const { css, issues } = generateStylesCss(set);
    expect(issues).toEqual([]);
    expect(css).toBe(
      [
        ":root {",
        "  --fx-elevation-1: 0px 2px 4px 0px rgba(0,0,0,.2), inset 1px 1px 0px 1px #fff;",
        "}",
        ".fx-elevation-1 {",
        "  box-shadow: var(--fx-elevation-1);",
        "}",
        "",
      ].join("\n"),
    );
  });

  it("emits filter and backdrop-filter for blurs and none for the shadow list", () => {
    const id = styleId();
    const set = withStyles(emptyTokenSet(), {
      effectStyles: {
        [id]: {
          id,
          name: "Glass",
          effects: [
            { type: "layer-blur", radius: 4 },
            { type: "background-blur", radius: 12 },
          ],
        },
      },
    });
    const { css } = generateStylesCss(set);
    expect(css).toContain("--fx-glass: none;");
    expect(css).toContain("  filter: blur(4px);");
    expect(css).toContain("  backdrop-filter: blur(12px);");
    expect(css).not.toContain("box-shadow");
  });

  it("binds shadow colors to variables", () => {
    const { collection, vars } = buildCollection(
      "C",
      ["Default"],
      [{ name: "color/shadow", type: "color", values: { Default: "#000" } }],
    );
    const id = styleId();
    const set = withStyles(tokenSetOf(collection), {
      effectStyles: {
        [id]: {
          id,
          name: "Soft",
          effects: [
            {
              type: "drop-shadow",
              x: 0,
              y: 1,
              blur: 2,
              spread: 0,
              color: { var: vars["color/shadow"]! },
            },
          ],
        },
      },
    });
    expect(generateStylesCss(set).css).toContain("--fx-soft: 0px 1px 2px 0px var(--color-shadow);");
  });

  it("drops an unsafe color and reports it", () => {
    const id = styleId();
    const set = withStyles(emptyTokenSet(), {
      effectStyles: {
        [id]: {
          id,
          name: "Bad",
          effects: [{ type: "drop-shadow", x: 0, y: 0, blur: 0, spread: 0, color: "red;}" }],
        },
      },
    });
    const { css, issues } = generateStylesCss(set);
    expect(css).toContain("--fx-bad: none;");
    expect(issues[0]).toMatchObject({ code: "unsafe_value", owner: id });
  });
});

describe("grid styles", () => {
  it("emits layout classes and overlay data", () => {
    const id = styleId();
    const set = withStyles(emptyTokenSet(), {
      gridStyles: {
        [id]: { id, name: "Desktop 12", columns: 12, gutter: 24, margin: 32, maxWidth: 1200 },
      },
    });
    const { css, grids, issues } = generateStylesCss(set);
    expect(issues).toEqual([]);
    expect(css).toBe(
      [
        ":root {",
        "  --grid-desktop-12-columns: 12;",
        "  --grid-desktop-12-gutter: 24px;",
        "  --grid-desktop-12-margin: 32px;",
        "  --grid-desktop-12-max-width: 1200px;",
        "}",
        ".grid-desktop-12 {",
        "  box-sizing: border-box;",
        "  display: grid;",
        "  grid-template-columns: repeat(var(--grid-desktop-12-columns), minmax(0, 1fr));",
        "  column-gap: var(--grid-desktop-12-gutter);",
        "  padding-inline: var(--grid-desktop-12-margin);",
        "  max-width: var(--grid-desktop-12-max-width);",
        "  margin-inline: auto;",
        "}",
        "",
      ].join("\n"),
    );
    expect(grids).toEqual([
      {
        id,
        name: "Desktop 12",
        slug: "desktop-12",
        className: "grid-desktop-12",
        columns: 12,
        gutter: "24px",
        margin: "32px",
        maxWidth: "1200px",
      },
    ]);
  });

  it("uses variables for bound gutter and margin and omits max-width when unset", () => {
    const { collection, vars } = buildCollection(
      "C",
      ["Default"],
      [
        { name: "space/4", type: "number", values: { Default: 16 }, scopes: ["spacing"] },
        { name: "space/raw", type: "number", values: { Default: 8 } },
      ],
    );
    const id = styleId();
    const set = withStyles(tokenSetOf(collection), {
      gridStyles: {
        [id]: {
          id,
          name: "Mobile",
          columns: 4,
          gutter: { var: vars["space/4"]! },
          margin: { var: vars["space/raw"]! },
        },
      },
    });
    const { css, grids } = generateStylesCss(set);
    expect(css).toContain("--grid-mobile-gutter: var(--space-4);");
    expect(css).toContain("--grid-mobile-margin: calc(var(--space-raw) * 1px);");
    expect(css).not.toContain("max-width");
    expect(grids[0]).toMatchObject({ gutter: "var(--space-4)", columns: 4 });
    expect(grids[0]?.maxWidth).toBeUndefined();
  });

  it("skips a grid whose binding is missing", () => {
    const id = styleId();
    const set = withStyles(emptyTokenSet(), {
      gridStyles: {
        [id]: { id, name: "G", columns: 2, gutter: { var: "nopenopenope" as never }, margin: 0 },
      },
    });
    const { css, grids, issues } = generateStylesCss(set);
    expect(css).toBe("");
    expect(grids).toEqual([]);
    expect(issues).toHaveLength(1);
  });
});

describe("naming", () => {
  it("slugifies style names like variable names", () => {
    const a = styleId();
    const set = withStyles(emptyTokenSet(), {
      effectStyles: {
        [a]: { id: a, name: "Card / Raised", effects: [{ type: "layer-blur", radius: 1 }] },
      },
    });
    expect(generateStylesCss(set).css).toContain(".fx-card-raised {");
  });
});

describe("units of bound aliases", () => {
  function aliased(aliasScopes: ("spacing" | "opacity")[] | undefined, targetPx: boolean) {
    const set = buildCollection(
      "C",
      ["Default"],
      [
        {
          name: "target",
          type: "number",
          values: { Default: 16 },
          ...(targetPx ? { scopes: ["spacing" as const] } : {}),
        },
        {
          name: "alias",
          type: "number",
          values: { Default: 0 },
          ...(aliasScopes ? { scopes: aliasScopes } : {}),
        },
      ],
    );
    set.collection.variables[set.vars.alias!]!.values[set.collection.defaultModeId] = {
      alias: set.vars.target!,
    };
    const id = styleId();
    return withStyles(tokenSetOf(set.collection), {
      gridStyles: {
        [id]: { id, name: "G", columns: 2, gutter: { var: set.vars.alias! }, margin: 0 },
      },
    });
  }

  it("does not scale a unitless alias of a px variable a second time", () => {
    const { css, issues } = generateStylesCss(aliased(undefined, true));
    expect(issues).toEqual([]);
    expect(css).toContain("--grid-g-gutter: var(--alias);");
  });

  it("uses the alias as is when a px alias already scales its unitless target", () => {
    const { css } = generateStylesCss(aliased(["spacing"], false));
    expect(css).toContain("--grid-g-gutter: var(--alias);");
  });

  it("scales when neither the alias nor its target has a unit", () => {
    const { css } = generateStylesCss(aliased(["opacity"], false));
    expect(css).toContain("--grid-g-gutter: calc(var(--alias) * 1px);");
  });
});

describe("raw style values", () => {
  it("rejects malformed line heights, families and shadow colors", () => {
    const text = styleId();
    const effect = styleId();
    const set = withStyles(emptyTokenSet(), {
      textStyles: {
        [text]: {
          id: text,
          name: "T",
          fontFamily: "Inter\\",
          fontWeight: 400,
          fontSize: 12,
          lineHeight: "1.5 !important",
          letterSpacing: 0,
        },
      },
      effectStyles: {
        [effect]: {
          id: effect,
          name: "E",
          effects: [
            { type: "drop-shadow", x: 0, y: 1, blur: 2, spread: 0, color: "rgba(0, 0, 0" },
            { type: "drop-shadow", x: 0, y: 4, blur: 8, spread: 0, color: "#0003" },
          ],
        },
      },
    });
    const { css, issues } = generateStylesCss(set);
    expect(issues).toEqual([
      { code: "unsafe_value", owner: text, field: "fontFamily" },
      { code: "unsafe_value", owner: text, field: "lineHeight" },
      { code: "unsafe_value", owner: effect, field: "effects.0.color" },
    ]);
    expect(css).toContain("--fx-e: 0px 4px 8px 0px #0003;");
    expect(css).toContain("--ts-t-size: 12px;");
  });
});
