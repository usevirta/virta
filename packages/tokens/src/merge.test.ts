import { createProjectDoc, newId, projectDoc, type ProjectSettings } from "@virta/schema";
import { describe, expect, it } from "vitest";
import { generateTokenCss } from "./generate-css";
import { mergeTokenSets, publishedTokenSet } from "./merge";
import { readTokenSet } from "./normalize";
import { createCollection, createVariable, setAlias } from "./ops";
import { buildCollection, tokenSetOf } from "./test-utils";

describe("library tokens in projects", () => {
  const library = () => {
    const brand = buildCollection(
      "Acme",
      ["Default"],
      [
        { name: "acme/primary", type: "color", values: { Default: "#2a5bd7" } },
        { name: "acme/internal", type: "color", values: { Default: "#123456" } },
      ],
    );
    const internal = brand.vars["acme/internal"]!;
    const variable = brand.collection.variables[internal];
    if (variable) variable.hiddenFromPublishing = true;
    return brand;
  };

  it("adds the library variables to the project css, leaving hidden ones out", () => {
    const own = buildCollection(
      "Theme",
      ["Default"],
      [{ name: "color/bg", type: "color", values: { Default: "#fff" } }],
    );
    const merged = mergeTokenSets(tokenSetOf(own.collection), [
      publishedTokenSet(tokenSetOf(library().collection)),
    ]);
    const { css, issues } = generateTokenCss(merged);
    expect(issues).toEqual([]);
    expect(css).toContain("--acme-primary: #2a5bd7;");
    expect(css).toContain("--color-bg: #fff;");
    expect(css).not.toContain("acme-internal");
  });

  const hiddenPalette = () => {
    const primitive = newId<"VarId">();
    const alias = newId<"VarId">();
    const brand = buildCollection(
      "Acme",
      ["Light", "Dark"],
      [
        { id: primitive, name: "raw", type: "color", values: { Light: "#fff", Dark: "#111" } },
        { id: alias, name: "internal", type: "color", values: { Light: { alias: primitive } } },
        { name: "acme/primary", type: "color", values: { Light: { alias: alias } } },
      ],
    );
    brand.collection.variables[primitive]!.hiddenFromPublishing = true;
    brand.collection.variables[alias]!.hiddenFromPublishing = true;
    return brand;
  };

  it("inlines a hidden alias chain in each mode, including an inherited alias", () => {
    const brand = hiddenPalette();
    const published = publishedTokenSet(tokenSetOf(brand.collection));
    const variables = published.collections[brand.collection.id]!.variables;
    expect(Object.keys(variables)).toEqual([brand.vars["acme/primary"]]);
    expect(variables[brand.vars["acme/primary"]!]!.values).toEqual({
      [brand.modes.Light!]: "#fff",
      [brand.modes.Dark!]: "#111",
    });
  });

  it("emits a project alias to a visible library variable backed by a hidden alias", () => {
    const acme = hiddenPalette();
    const own = buildCollection(
      "Theme",
      ["Default"],
      [
        {
          name: "color/accent",
          type: "color",
          values: { Default: { alias: acme.vars["acme/primary"]! } },
        },
      ],
    );
    const merged = mergeTokenSets(tokenSetOf(own.collection), [
      publishedTokenSet(tokenSetOf(acme.collection)),
    ]);
    const { css, issues } = generateTokenCss(merged);
    expect(issues).toEqual([]);
    expect(css).toContain("--color-accent: var(--acme-primary);");
    expect(css).toContain("--acme-primary: #fff;");
    expect(css).toContain("--acme-primary: #111;");
  });

  const theme = (name: string, value: string, override?: string) =>
    tokenSetOf(
      buildCollection(
        name,
        ["Default"],
        [
          {
            name: override ? "accent" : "color/primary",
            type: "color",
            values: { Default: value },
            ...(override ? { cssName: override } : {}),
          },
        ],
      ).collection,
    );

  it("prefers the project on an emitted CSS name collision", () => {
    const merged = mergeTokenSets(theme("Alpha", "#123"), [
      theme("Zeta", "#abc", "--color-primary"),
    ]);
    expect(generateTokenCss(merged)).toEqual({
      issues: [],
      css: ":root {\n  --color-primary: #123;\n}\n",
    });
  });

  it("prefers libraries in link order on an emitted CSS name collision", () => {
    const alpha = theme("Alpha", "#123");
    const zeta = theme("Zeta", "#abc", "--color-primary");
    for (const [first, second] of [
      [alpha, zeta],
      [zeta, alpha],
    ] as const) {
      expect(generateTokenCss(mergeTokenSets(tokenSetOf(), [first, second]))).toEqual(
        generateTokenCss(first),
      );
    }
  });

  it("keeps the project's own entries over library entries with the same id", () => {
    const acme = library();
    const own = { ...acme.collection, name: "Mine" };
    const merged = mergeTokenSets(tokenSetOf(own), [
      publishedTokenSet(tokenSetOf(acme.collection)),
    ]);
    expect(Object.values(merged.collections).map((collection) => collection.name)).toEqual([
      "Mine",
    ]);
    expect(mergeTokenSets(tokenSetOf(own), [])).toEqual(tokenSetOf(own));
  });

  it("lets a project variable alias a linked library's variable of the same type", () => {
    const settings: ProjectSettings = {
      breakpoints: [{ id: "desktop", name: "Desktop", width: 1280 }],
      defaultBreakpointId: "desktop",
      visualEditor: { writeTailwind: false },
    };
    const project = projectDoc(createProjectDoc({ settings, libraryPrefix: "v" }, "system"));
    const { collectionId, modeId } = createCollection(project, { name: "Theme" }, "user");
    const accent = createVariable(project, collectionId, { name: "accent", type: "color" }, "user");
    const acme = library();
    const linked = [publishedTokenSet(tokenSetOf(acme.collection))];
    const target = acme.vars["acme/primary"]!;
    expect(() => {
      setAlias(project, collectionId, accent.id, modeId, target, "user");
    }).toThrow();
    setAlias(project, collectionId, accent.id, modeId, target, "user", linked);
    const merged = mergeTokenSets(readTokenSet(project).tokens, linked);
    expect(generateTokenCss(merged).css).toContain("--accent: var(--acme-primary);");
  });
});
