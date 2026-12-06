import { describe, expect, it } from "vitest";
import { generateTokenCss, htmlAttributes } from "./generate-css";
import { buildCollection, tokenSetOf } from "./test-utils";
import { effectiveUnits, indexVariables, resolveValue } from "./values";
import type { ModeId, VarId } from "@virta/schema";

describe("generateTokenCss", () => {
  it("reproduces the example of the spec (default mode under :root, other modes by attribute)", () => {
    const { collection } = buildCollection(
      "Theme",
      ["light", "dark"],
      [
        { name: "color/bg", type: "color", values: { light: "#fff", dark: "#0e0e10" } },
        {
          name: "color/brand/primary",
          type: "color",
          values: { light: "#2a5bd7", dark: "#6d93ff" },
        },
      ],
    );
    const { css, issues } = generateTokenCss(tokenSetOf(collection));
    expect(issues).toEqual([]);
    expect(css).toBe(
      [
        ':root, [data-mode-theme="light"] {',
        "  --color-bg: #fff;",
        "  --color-brand-primary: #2a5bd7;",
        "}",
        '[data-mode-theme="dark"] {',
        "  --color-bg: #0e0e10;",
        "  --color-brand-primary: #6d93ff;",
        "}",
        "",
      ].join("\n"),
    );
  });

  it("uses plain :root for a single mode collection", () => {
    const { collection } = buildCollection(
      "Base",
      ["Default"],
      [{ name: "color/x", type: "color", values: { Default: "red" } }],
    );
    expect(generateTokenCss(tokenSetOf(collection)).css).toBe(":root {\n  --color-x: red;\n}\n");
  });

  it("emits aliases, including chains and cross collection aliases, as var()", () => {
    const base = buildCollection(
      "Base",
      ["Default"],
      [{ name: "color/blue", type: "color", values: { Default: "#00f" } }],
    );
    const semantic = buildCollection(
      "Semantic",
      ["Default"],
      [
        {
          name: "color/primary",
          type: "color",
          values: { Default: { alias: base.vars["color/blue"]! } },
        },
      ],
    );
    const component = buildCollection(
      "Component",
      ["Default"],
      [
        {
          name: "button/bg",
          type: "color",
          values: { Default: { alias: semantic.vars["color/primary"]! } },
        },
      ],
    );
    const { css, issues } = generateTokenCss(
      tokenSetOf(base.collection, semantic.collection, component.collection),
    );
    expect(issues).toEqual([]);
    expect(css).toContain("--color-primary: var(--color-blue);");
    expect(css).toContain("--button-bg: var(--color-primary);");
  });

  it("adds px only when every scope is dimensional, with a per-variable override", () => {
    const { collection, vars } = buildCollection(
      "Base",
      ["Default"],
      [
        { name: "radius/md", type: "number", values: { Default: 8 }, scopes: ["radius"] },
        { name: "space/gap", type: "number", values: { Default: 4 }, scopes: ["gap", "spacing"] },
        { name: "opacity/half", type: "number", values: { Default: 0.5 }, scopes: ["opacity"] },
        { name: "mixed", type: "number", values: { Default: 3 }, scopes: ["radius", "opacity"] },
        { name: "no-scope", type: "number", values: { Default: 7 } },
        { name: "forced-px", type: "number", values: { Default: 2 }, scopes: ["opacity"] },
        { name: "forced-plain", type: "number", values: { Default: 9 }, scopes: ["size"] },
      ],
    );
    const { css } = generateTokenCss(tokenSetOf(collection), {
      units: { [vars["forced-px"]!]: "px", [vars["forced-plain"]!]: "" },
    });
    expect(css).toContain("--radius-md: 8px;");
    expect(css).toContain("--space-gap: 4px;");
    expect(css).toContain("--opacity-half: 0.5;");
    expect(css).toContain("--mixed: 3;");
    expect(css).toContain("--no-scope: 7;");
    expect(css).toContain("--forced-px: 2px;");
    expect(css).toContain("--forced-plain: 9;");
  });

  it("honors the cssName override", () => {
    const { collection } = buildCollection(
      "Base",
      ["Default"],
      [{ name: "color/brand", type: "color", values: { Default: "red" }, cssName: "--brand" }],
    );
    expect(generateTokenCss(tokenSetOf(collection)).css).toContain("--brand: red;");
  });

  it("exposes booleans and strings as custom properties", () => {
    const { collection } = buildCollection(
      "Flags",
      ["Default"],
      [
        { name: "flag/beta", type: "boolean", values: { Default: true } },
        {
          name: "font/body",
          type: "string",
          values: { Default: "Inter, sans-serif" },
          scopes: ["font-family"],
        },
        { name: "label", type: "string", values: { Default: 'say "hi"' } },
      ],
    );
    const { css } = generateTokenCss(tokenSetOf(collection));
    expect(css).toContain("--flag-beta: true;");
    expect(css).toContain("--font-body: Inter, sans-serif;");
    expect(css).toContain('--label: "say \\"hi\\"";');
  });

  it("falls back to the default mode by omission when a mode has no value", () => {
    const { collection } = buildCollection(
      "Theme",
      ["light", "dark"],
      [{ name: "a", type: "color", values: { light: "#111" } }],
    );
    const { css } = generateTokenCss(tokenSetOf(collection));
    expect(css).toBe(':root, [data-mode-theme="light"] {\n  --a: #111;\n}\n');
  });

  it("detects alias cycles, reports them and never emits the variables involved", () => {
    const a = buildCollection(
      "C",
      ["Default"],
      [
        { name: "a", type: "color", values: { Default: "#000" } },
        { name: "b", type: "color", values: { Default: "#000" } },
        { name: "c", type: "color", values: { Default: "#000" } },
        { name: "ok", type: "color", values: { Default: "#fff" } },
      ],
    );
    const A = a.vars.a!;
    const B = a.vars.b!;
    const C = a.vars.c!;
    const variables = a.collection.variables;
    const mode = a.collection.defaultModeId;
    variables[A]!.values[mode] = { alias: B };
    variables[B]!.values[mode] = { alias: A };
    variables[C]!.values[mode] = { alias: A };
    const { css, issues } = generateTokenCss(tokenSetOf(a.collection));
    expect(css).toBe(":root {\n  --ok: #fff;\n}\n");
    const cycle = issues.find((issue) => issue.code === "alias_cycle");
    expect(cycle && "variables" in cycle ? [...cycle.variables].sort() : []).toEqual([A, B].sort());
    expect(issues).toContainEqual({ code: "broken_alias_dependency", variable: C });
  });

  it("reports a self alias and a missing alias target", () => {
    const set = buildCollection(
      "C",
      ["Default"],
      [
        { name: "self", type: "color", values: { Default: "#000" } },
        { name: "dangling", type: "color", values: { Default: "#000" } },
      ],
    );
    const mode = set.collection.defaultModeId;
    const self = set.vars.self!;
    const dangling = set.vars.dangling!;
    set.collection.variables[self]!.values[mode] = { alias: self };
    set.collection.variables[dangling]!.values[mode] = { alias: "doesnotexist" as never };
    const { css, issues } = generateTokenCss(tokenSetOf(set.collection));
    expect(css).toBe("");
    expect(issues.map((i) => i.code).sort()).toEqual(["alias_cycle", "missing_alias_target"]);
  });

  it("skips values that could break out of the declaration", () => {
    const { collection } = buildCollection(
      "C",
      ["Default"],
      [
        { name: "evil", type: "color", values: { Default: "red; } body { display: none" } },
        { name: "fine", type: "color", values: { Default: "blue" } },
      ],
    );
    const { css, issues } = generateTokenCss(tokenSetOf(collection));
    expect(css).toBe(":root {\n  --fine: blue;\n}\n");
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: "unsafe_value" });
  });

  it("reports duplicate custom property names", () => {
    const { collection } = buildCollection(
      "C",
      ["Default"],
      [
        { name: "a/b", type: "color", values: { Default: "red" } },
        { name: "a-b", type: "color", values: { Default: "blue" } },
      ],
    );
    expect(generateTokenCss(tokenSetOf(collection)).issues[0]).toMatchObject({
      code: "duplicate_css_name",
      cssName: "--a-b",
    });
  });
});

describe("htmlAttributes", () => {
  const flags = buildCollection(
    "Flags",
    ["Default"],
    [
      { name: "flag/beta", type: "boolean", values: { Default: true } },
      { name: "flag/off", type: "boolean", values: { Default: false } },
      { name: "brand/name", type: "string", values: { Default: "Virta" } },
      { name: "color/x", type: "color", values: { Default: "red" } },
    ],
  );

  it("outputs data-<cssName> for booleans and strings only", () => {
    expect(htmlAttributes(tokenSetOf(flags.collection))).toEqual({
      "data-flag-beta": "true",
      "data-flag-off": "false",
      "data-brand-name": "Virta",
    });
  });

  it("adds the forced mode attribute and resolves values in that mode", () => {
    const theme = buildCollection(
      "Theme",
      ["light", "dark"],
      [{ name: "flag/compact", type: "boolean", values: { light: false, dark: true } }],
    );
    const set = tokenSetOf(theme.collection);
    expect(htmlAttributes(set)).toEqual({ "data-flag-compact": "false" });
    expect(htmlAttributes(set, { [theme.collection.id]: theme.modes.dark! })).toEqual({
      "data-mode-theme": "dark",
      "data-flag-compact": "true",
    });
  });

  it("resolves aliases and skips cycles", () => {
    const set = buildCollection(
      "C",
      ["Default"],
      [
        { name: "base", type: "boolean", values: { Default: true } },
        { name: "alias", type: "boolean", values: { Default: "x" } },
        { name: "loop", type: "boolean", values: { Default: true } },
      ],
    );
    const mode = set.collection.defaultModeId;
    const vars = set.collection.variables;
    vars[set.vars.alias!]!.values[mode] = { alias: set.vars.base! };
    vars[set.vars.loop!]!.values[mode] = { alias: set.vars.loop! };
    expect(htmlAttributes(tokenSetOf(set.collection))).toEqual({
      "data-base": "true",
      "data-alias": "true",
    });
  });
});

describe("raw value grammar", () => {
  it("rejects malformed colors and font families without consuming the next declaration", () => {
    const { collection } = buildCollection(
      "C",
      ["Default"],
      [
        { name: "a-open-paren", type: "color", values: { Default: "rgb(0, 0, 0" } },
        { name: "b-escape", type: "color", values: { Default: "red\\" } },
        {
          name: "c-family",
          type: "string",
          values: { Default: '"Inter\\", serif' },
          scopes: ["font-family"],
        },
        { name: "d-fine", type: "color", values: { Default: "rgb(0 0 0 / 50%)" } },
        {
          name: "e-family",
          type: "string",
          values: { Default: '"Inter Var", system-ui, sans-serif' },
          scopes: ["font-family"],
        },
      ],
    );
    const { css, issues } = generateTokenCss(tokenSetOf(collection));
    expect(css).toBe(
      [
        ":root {",
        "  --d-fine: rgb(0 0 0 / 50%);",
        '  --e-family: "Inter Var", system-ui, sans-serif;',
        "}",
        "",
      ].join("\n"),
    );
    expect(issues.map((issue) => issue.code)).toEqual([
      "unsafe_value",
      "unsafe_value",
      "unsafe_value",
    ]);
  });
});

describe("normalized input", () => {
  it("skips and reports invalid entries instead of failing the whole set", () => {
    const { collection } = buildCollection(
      "C",
      ["Default"],
      [{ name: "ok", type: "color", values: { Default: "red" } }],
    );
    const set = tokenSetOf(collection);
    (collection.variables as Record<string, unknown>)["brokenvar001"] = {
      id: "brokenvar001",
      name: "broken",
      type: "color",
    };
    const { css, issues } = generateTokenCss(set);
    expect(css).toBe(":root {\n  --ok: red;\n}\n");
    expect(issues).toEqual([
      { code: "invalid_entry", path: ["collections", collection.id, "variables", "brokenvar001"] },
    ]);
  });
});

describe("mode and attribute collisions", () => {
  it("never lets a variable attribute overwrite the forced data-mode attribute", () => {
    const theme = buildCollection(
      "Theme",
      ["light", "dark"],
      [
        { name: "mode/theme", type: "string", values: { light: "evil", dark: "evil" } },
        { name: "flag/x", type: "boolean", values: { light: false, dark: true } },
      ],
    );
    const set = tokenSetOf(theme.collection);
    expect(htmlAttributes(set, { [theme.collection.id]: theme.modes.dark! })).toEqual({
      "data-mode-theme": "dark",
      "data-flag-x": "true",
    });
    expect(generateTokenCss(set).issues).toEqual([
      {
        code: "reserved_attribute",
        variable: theme.vars["mode/theme"],
        attribute: "data-mode-theme",
      },
    ]);
  });

  it("selects modes with a duplicate slug by id and reports them", () => {
    const theme = buildCollection(
      "Theme",
      ["Dark", "dark!"],
      [{ name: "a", type: "color", values: { Dark: "#000", "dark!": "#111" } }],
    );
    const second = theme.modes["dark!"]!;
    const { css, issues } = generateTokenCss(tokenSetOf(theme.collection));
    expect(css).toContain(`[data-mode-theme="${second}"] {\n  --a: #111;\n}`);
    expect(issues).toEqual([
      { code: "duplicate_mode_slug", collection: theme.collection.id, modes: [second] },
    ]);
    expect(htmlAttributes(tokenSetOf(theme.collection), { [theme.collection.id]: second })).toEqual(
      { "data-mode-theme": second },
    );
  });
});

describe("aliases per mode", () => {
  it("accepts opposite aliases in mutually exclusive modes", () => {
    const theme = buildCollection(
      "Theme",
      ["light", "dark"],
      [
        { name: "a", type: "color", values: { light: "#111", dark: "#222" } },
        { name: "b", type: "color", values: { light: "#333", dark: "#444" } },
      ],
    );
    const a = theme.vars.a!;
    const b = theme.vars.b!;
    theme.collection.variables[a]!.values[theme.modes.light!] = { alias: b };
    theme.collection.variables[b]!.values[theme.modes.dark!] = { alias: a };
    const { css, issues } = generateTokenCss(tokenSetOf(theme.collection));
    expect(issues).toEqual([]);
    expect(css).toBe(
      [
        ':root, [data-mode-theme="light"] {',
        "  --a: var(--b);",
        "  --b: #333;",
        "}",
        '[data-mode-theme="dark"] {',
        "  --a: #222;",
        "  --b: var(--a);",
        "}",
        "",
      ].join("\n"),
    );
  });

  it("still reports a cycle that one mode selection realizes across collections", () => {
    const one = buildCollection(
      "One",
      ["light", "dark"],
      [{ name: "a", type: "color", values: { light: "#111", dark: "#222" } }],
    );
    const two = buildCollection(
      "Two",
      ["x", "y"],
      [{ name: "b", type: "color", values: { x: "#333", y: "#444" } }],
    );
    one.collection.variables[one.vars.a!]!.values[one.modes.dark!] = { alias: two.vars.b! };
    two.collection.variables[two.vars.b!]!.values[two.modes.y!] = { alias: one.vars.a! };
    const { issues } = generateTokenCss(tokenSetOf(one.collection, two.collection));
    expect(issues).toEqual([{ code: "alias_cycle", variables: [one.vars.a!, two.vars.b!].sort() }]);
  });

  it("resolves a boolean alias chain longer than 64 variables", () => {
    const specs = Array.from({ length: 65 }, (_, i) => ({
      name: `chain/${String(i).padStart(2, "0")}`,
      type: "boolean" as const,
      values: { Default: true },
    }));
    const chain = buildCollection("Chain", ["Default"], specs);
    const mode = chain.collection.defaultModeId;
    for (let i = 0; i < 64; i += 1) {
      const id = chain.vars[specs[i]!.name]!;
      chain.collection.variables[id]!.values[mode] = { alias: chain.vars[specs[i + 1]!.name]! };
    }
    const attributes = htmlAttributes(tokenSetOf(chain.collection));
    expect(Object.keys(attributes)).toHaveLength(65);
    expect(attributes["data-chain-00"]).toBe("true");
  });
});

describe("units along alias chains", () => {
  it("gives a unitless alias of a px variable the px unit in every mode", () => {
    const set = buildCollection(
      "Space",
      ["compact", "wide"],
      [
        { name: "space/4", type: "number", values: { compact: 16, wide: 16 }, scopes: ["spacing"] },
        { name: "gap", type: "number", values: { compact: 0, wide: 24 } },
      ],
    );
    set.collection.variables[set.vars.gap!]!.values[set.modes.compact!] = {
      alias: set.vars["space/4"]!,
    };
    const { css } = generateTokenCss(tokenSetOf(set.collection));
    expect(css).toContain("--gap: var(--space-4);");
    expect(css).toContain("--gap: 24px;");
  });

  it("scales a unitless target when a px variable aliases it", () => {
    const set = buildCollection(
      "Space",
      ["Default"],
      [
        { name: "raw", type: "number", values: { Default: 8 } },
        { name: "space/2", type: "number", values: { Default: 0 }, scopes: ["spacing"] },
      ],
    );
    set.collection.variables[set.vars["space/2"]!]!.values[set.collection.defaultModeId] = {
      alias: set.vars.raw!,
    };
    expect(generateTokenCss(tokenSetOf(set.collection)).css).toBe(
      ":root {\n  --raw: 8;\n  --space-2: calc(var(--raw) * 1px);\n}\n",
    );
  });
});

describe("forced modes on <html>", () => {
  it("resolves an alias into another multi-mode collection under the mode forced on <html>", () => {
    const primitives = buildCollection(
      "Primitives",
      ["light", "dark"],
      [{ name: "blue", type: "color", values: { light: "#2a5bd7", dark: "#6d93ff" } }],
    );
    const theme = buildCollection(
      "Theme",
      ["brand", "mono"],
      [
        {
          name: "accent",
          type: "color",
          values: { brand: { alias: primitives.vars.blue! }, mono: "#888" },
        },
      ],
    );
    const set = tokenSetOf(primitives.collection, theme.collection);
    const { css, issues } = generateTokenCss(set);
    expect(issues).toEqual([]);
    // Every block applies to <html>: :root and the forced [data-mode-primitives="dark"] both
    // match it, so var(--blue) in --accent is substituted with the dark value on <html>.
    expect(css).toBe(
      [
        ':root, [data-mode-primitives="light"] {',
        "  --blue: #2a5bd7;",
        "}",
        '[data-mode-primitives="dark"] {',
        "  --blue: #6d93ff;",
        "}",
        ':root, [data-mode-theme="brand"] {',
        "  --accent: var(--blue);",
        "}",
        '[data-mode-theme="mono"] {',
        "  --accent: #888;",
        "}",
        "",
      ].join("\n"),
    );
    const forced = { [primitives.collection.id]: primitives.modes.dark! };
    expect(htmlAttributes(set, forced)).toEqual({ "data-mode-primitives": "dark" });
    const index = indexVariables(set);
    expect(resolveValue(index, theme.vars.accent!, forced)).toBe("#6d93ff");
  });
});

describe("case-insensitive attribute names", () => {
  it("reserves data-mode-* whatever the case of a cssName override", () => {
    const theme = buildCollection(
      "Theme",
      ["light", "dark"],
      [
        {
          name: "label",
          type: "string",
          values: { light: "x", dark: "y" },
          cssName: "--MODE-Theme",
        },
        {
          name: "flag",
          type: "boolean",
          values: { light: true, dark: true },
          cssName: "--Flag-Beta",
        },
      ],
    );
    const set = tokenSetOf(theme.collection);
    expect(htmlAttributes(set, { [theme.collection.id]: theme.modes.dark! })).toEqual({
      "data-mode-theme": "dark",
      "data-flag-beta": "true",
    });
    expect(generateTokenCss(set).issues).toEqual([
      { code: "reserved_attribute", variable: theme.vars.label, attribute: "data-mode-theme" },
    ]);
  });
});

describe("units with mode-exclusive aliases", () => {
  it("propagates px through opposite aliases in exclusive modes to a fixed point", () => {
    // `b` sorts before `a`, so a depth-first walk would settle `a` while `b` is still pending.
    const b = "aaaaaaaaaaab" as VarId;
    const a = "bbbbbbbbbbba" as VarId;
    const set = buildCollection(
      "Space",
      ["light", "dark"],
      [
        { id: a, name: "a", type: "number", values: { light: 0, dark: 4 } },
        { id: b, name: "b", type: "number", values: { light: 0, dark: 0 } },
        { name: "px", type: "number", values: { light: 8, dark: 8 }, scopes: ["spacing"] },
      ],
    );
    const { light, dark } = set.modes as { light: ModeId; dark: ModeId };
    const variables = set.collection.variables;
    variables[a]!.values[light] = { alias: b };
    variables[b]!.values[dark] = { alias: a };
    variables[b]!.values[light] = { alias: set.vars.px! };
    const units = effectiveUnits(indexVariables(tokenSetOf(set.collection)));
    expect(units.get(a)).toBe("px");
    expect(units.get(b)).toBe("px");
    const { css, issues } = generateTokenCss(tokenSetOf(set.collection));
    expect(issues).toEqual([]);
    expect(css).toBe(
      [
        ':root, [data-mode-space="light"] {',
        "  --a: var(--b);",
        "  --b: var(--px);",
        "  --px: 8px;",
        "}",
        '[data-mode-space="dark"] {',
        "  --a: 4px;",
        "  --b: var(--a);",
        "  --px: 8px;",
        "}",
        "",
      ].join("\n"),
    );
  });
});

describe("alias graphs across thousands of collections", () => {
  const COUNT = 10_000;

  function ring(type: "color" | "boolean", closed: boolean) {
    const sets = Array.from({ length: COUNT }, (_, i) =>
      buildCollection(
        `c${i}`,
        ["Default"],
        [{ name: `v${i}`, type, values: { Default: type === "color" ? "#000" : true } }],
      ),
    );
    sets.forEach((set, i) => {
      const next = sets[(i + 1) % COUNT]!;
      if (!closed && i === COUNT - 1) return;
      set.collection.variables[set.vars[`v${i}`]!]!.values[set.collection.defaultModeId] = {
        alias: next.vars[`v${(i + 1) % COUNT}`]!,
      };
    });
    return { set: tokenSetOf(...sets.map((s) => s.collection)), sets };
  }

  it("reports a 10,000-collection alias ring without overflowing the stack", () => {
    const { set } = ring("color", true);
    const { css, issues } = generateTokenCss(set);
    expect(css).toBe("");
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: "alias_cycle" });
    expect(issues[0] && "variables" in issues[0] ? issues[0].variables : []).toHaveLength(COUNT);
  });

  it("resolves a 10,000-collection alias chain", () => {
    const { set } = ring("boolean", false);
    const attributes = htmlAttributes(set);
    expect(attributes["data-v0"]).toBe("true");
    expect(Object.keys(attributes)).toHaveLength(COUNT);
  });
});
