import { describe, expect, it } from "vitest";
import { importFigmaVariables } from "../figma/import-json";
import { planImport } from "../import-merge";
import { buildCollection, tokenSetOf } from "../test-utils";
import { cssToDtcgColor, dtcgColorToCss } from "./color";
import { exportDtcg } from "./export";
import { importDtcg } from "./import";

function roundTrip(set: ReturnType<typeof tokenSetOf>) {
  const { document, issues } = exportDtcg(set);
  const result = importDtcg([{ name: "t.json", content: JSON.stringify(document) }]);
  return { document, exportIssues: issues, ...result };
}

describe("DTCG colors", () => {
  it("converts CSS colors to color objects and back through their components", () => {
    expect(cssToDtcgColor("#ff000080")).toMatchObject({
      colorSpace: "srgb",
      components: [1, 0, 0],
      hex: "#ff0000",
      alpha: 0.501961,
    });
    expect(cssToDtcgColor("rgb(255 0 0 / 50%)")).toMatchObject({ colorSpace: "srgb", alpha: 0.5 });
    expect(cssToDtcgColor("hsl(200, 50%, 50%)")).toEqual({
      colorSpace: "hsl",
      components: [200, 50, 50],
    });
    expect(cssToDtcgColor("color(display-p3 1 0 0)")).toEqual({
      colorSpace: "display-p3",
      components: [1, 0, 0],
    });
    expect(cssToDtcgColor("oklch(70% 0.1 200)")).toEqual({
      colorSpace: "oklch",
      components: [0.7, 0.1, 200],
    });
    expect(cssToDtcgColor("rebeccapurple")).toBeUndefined();
    expect(cssToDtcgColor("rgb(1 2)")).toBeUndefined();
    expect(dtcgColorToCss({ colorSpace: "hwb", components: [0, 0, 0] })).toBe("#ff0000");
  });

  it("reads components before the hex fallback", () => {
    const { tokens, issues } = importDtcg([
      {
        name: "c.json",
        content: {
          red: {
            $type: "color",
            $value: { colorSpace: "display-p3", components: [1, 0, 0], hex: "#ff0000" },
          },
          odd: {
            $type: "color",
            $value: { colorSpace: "unknown-space", components: [1, 0, 0], hex: "#00ff00" },
          },
        },
      },
    ]);
    expect(issues).toEqual([]);
    const values = Object.fromEntries(
      Object.values(Object.values(tokens.collections)[0]!.variables).map((v) => [
        v.name,
        Object.values(v.values)[0],
      ]),
    );
    expect(values).toEqual({ red: "color(display-p3 1 0 0)", odd: "#00ff00" });
  });

  it("keeps a color DTCG cannot express as a Virta-only token and reports it", () => {
    const { collection } = buildCollection(
      "C",
      ["M"],
      [{ name: "c/named", type: "color", values: { M: "rebeccapurple" } }],
    );
    const { document, exportIssues, tokens } = roundTrip(tokenSetOf(collection));
    expect(exportIssues).toEqual([
      { code: "non_standard_type", variable: Object.keys(collection.variables)[0], type: "color" },
    ]);
    expect(JSON.stringify(document)).not.toContain('"$type"');
    const variable = Object.values(Object.values(tokens.collections)[0]!.variables)[0]!;
    expect(variable.type).toBe("color");
    expect(Object.values(variable.values)).toEqual(["rebeccapurple"]);
  });
});

describe("DTCG paths and sparse modes", () => {
  it.each([
    ["token first", ["brand", "brand/primary"]],
    ["group first", ["brand/primary", "brand"]],
  ])("exports a name that prefixes another as $root (%s)", (_label, names) => {
    const specs = names.map((name, i) => ({
      name,
      type: "color" as const,
      values: { M: i === 0 ? "#111111" : "#222222" },
    }));
    const { collection, vars } = buildCollection(
      "C",
      ["M"],
      [...specs, { name: "ref", type: "color", values: { M: "#000000" } }],
    );
    collection.variables[vars.ref!]!.values = {
      [collection.defaultModeId]: { alias: vars.brand! },
    };
    const { document, exportIssues, tokens } = roundTrip(tokenSetOf(collection));
    expect(exportIssues).toEqual([]);
    expect(document.C).toMatchObject({
      brand: { $root: { $type: "color" }, primary: { $type: "color" } },
      ref: { $value: "{C.brand.$root}" },
    });
    const imported = Object.values(Object.values(tokens.collections)[0]!.variables);
    const byName = Object.fromEntries(imported.map((v) => [v.name, v]));
    expect(Object.keys(byName).sort()).toEqual(["brand", "brand/primary", "ref"]);
    expect(byName.ref?.values[Object.keys(byName.ref.values)[0] as never]).toEqual({
      alias: byName.brand?.id,
    });
  });

  it("preserves a variable that only has a value in a non-default mode", () => {
    const { collection, modes, vars } = buildCollection(
      "C",
      ["light", "dark"],
      [{ name: "only/dark", type: "number", values: { dark: 5 } }],
    );
    const { exportIssues, tokens } = roundTrip(tokenSetOf(collection));
    expect(exportIssues.map((i) => i.code)).toEqual(["sparse_default"]);
    const imported = Object.values(tokens.collections)[0]!;
    const variable = Object.values(imported.variables)[0]!;
    const dark = imported.modes.find((m) => m.name === "dark")!;
    expect(variable.values).toEqual({ [dark.id]: 5 });
    void modes;
    void vars;
  });
});

describe("hostile input never throws", () => {
  function prng(seed: number) {
    let state = seed;
    return () => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 2 ** 32;
    };
  }
  const KEYS = [
    "$value",
    "$type",
    "$root",
    "$extensions",
    "com.virta",
    "com.virta.modes",
    "com.virta.collection",
    "modes",
    "name",
    "scopes",
    "type",
    "sparse",
    "toString",
    "valueOf",
    "__proto__",
    "constructor",
    "a",
    "b",
    "meta",
    "variableCollections",
    "variables",
    "id",
    "valuesByMode",
    "resolvedType",
    "variableCollectionId",
    "modeId",
    "defaultModeId",
    "alias",
    "r",
    "g",
    "b",
  ];
  const LEAVES: unknown[] = [
    "{a}",
    "{a.b}",
    "{b.$root}",
    "#fff",
    "red",
    "color",
    "dimension",
    "fontFamily",
    "VARIABLE_ALIAS",
    "COLOR",
    "FLOAT",
    "a",
    1,
    -1,
    Number.MAX_VALUE,
    0.5,
    true,
    false,
    null,
    "",
    "x".repeat(5000),
  ];
  function junk(random: () => number, depth: number): unknown {
    const roll = random();
    if (depth > 5 || roll < 0.35) return LEAVES[Math.floor(random() * LEAVES.length)];
    if (roll < 0.5)
      return Array.from({ length: Math.floor(random() * 4) }, () => junk(random, depth + 1));
    const out: Record<string, unknown> = {};
    for (let i = Math.floor(random() * 6); i > 0; i -= 1) {
      Object.defineProperty(out, KEYS[Math.floor(random() * KEYS.length)]!, {
        value: junk(random, depth + 1),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
    return out;
  }

  it("importers, export and merge survive random nested junk", () => {
    const random = prng(7);
    for (let i = 0; i < 400; i += 1) {
      const value = junk(random, 0);
      const text = JSON.stringify(value);
      const dtcg = importDtcg([
        { name: "f.json", content: value },
        { name: "g.json", content: text },
      ]);
      const figma = importFigmaVariables(value);
      for (const result of [dtcg, figma]) {
        expect(() => exportDtcg(result.tokens)).not.toThrow();
        expect(() => planImport(result.tokens, result.tokens, "overwrite")).not.toThrow();
      }
    }
  });

  it("survives objects that cannot be converted to strings", () => {
    const content = {
      a: {
        $type: { toString: 1 },
        $value: { toString: 1 },
        $extensions: { "com.virta": { scopes: [{ toString: 1 }], type: { toString: 1 } } },
      },
    };
    expect(() =>
      importDtcg([{ name: "f.json", content: JSON.parse(JSON.stringify(content)) }]),
    ).not.toThrow();
    const figma = {
      variableCollections: {
        c: { id: "c", name: "C", modes: [{ modeId: "m", name: "M" }], defaultModeId: "m" },
      },
      variables: {
        v: {
          id: "v",
          name: "v",
          variableCollectionId: "c",
          resolvedType: "FLOAT",
          valuesByMode: { m: 1 },
          scopes: ["x"],
        },
      },
    };
    expect(() => importFigmaVariables(figma)).not.toThrow();
  });

  it("resolves a long untyped alias chain without recursion", () => {
    const content: Record<string, unknown> = { t0: { $value: "#abc" } };
    for (let i = 1; i < 3000; i += 1) content[`t${i}`] = { $value: `{t${i - 1}}` };
    const { tokens, issues } = importDtcg([{ name: "chain.json", content }]);
    expect(issues).toEqual([]);
    expect(Object.keys(Object.values(tokens.collections)[0]!.variables)).toHaveLength(3000);
  });
});

describe("import consistency", () => {
  it("drops aliases to a variable that lost its last valid value", () => {
    const content = {
      bad: { $type: "color", $value: "red; x" },
      mid: { $type: "color", $value: "{bad}" },
      top: { $type: "color", $value: "{mid}" },
      ok: { $type: "color", $value: "#abc" },
    };
    const { tokens, issues } = importDtcg([{ name: "x.json", content }]);
    expect(
      Object.values(Object.values(tokens.collections)[0]!.variables).map((v) => v.name),
    ).toEqual(["ok"]);
    expect(issues.filter((i) => i.code === "unknown_alias_target")).toHaveLength(2);
  });
});

describe("planImport alias validation", () => {
  it("does not remap an alias to a same-name variable of another type", () => {
    const existing = buildCollection("C", ["M"], [{ name: "n", type: "number", values: { M: 1 } }]);
    const incoming = importDtcg([
      {
        name: "i.json",
        content: {
          C: {
            $extensions: { "com.virta.collection": { modes: ["M"], defaultMode: "M" } },
            n: { $type: "color", $value: "#fff" },
            link: { $type: "color", $value: "{C.n}" },
          },
        },
      },
    ]).tokens;
    const plan = planImport(tokenSetOf(existing.collection), incoming, "overwrite");
    expect(plan.entries.find((e) => e.variable === "n")).toMatchObject({
      status: "skipped",
      reason: "type_mismatch",
    });
    expect(plan.entries.find((e) => e.variable === "link")).toMatchObject({
      status: "skipped",
      reason: "alias_type_mismatch",
    });
    const merged = Object.values(plan.tokens.collections)[0]!;
    expect(Object.values(merged.variables).map((v) => v.name)).toEqual(["n"]);
  });

  it("does not introduce an alias cycle", () => {
    const existing = buildCollection(
      "C",
      ["M"],
      [
        { name: "p", type: "color", values: { M: "#111111" } },
        { name: "q", type: "color", values: { M: "#222222" } },
      ],
    );
    const mode = existing.collection.defaultModeId;
    existing.collection.variables[existing.vars.p!]!.values = {
      [mode]: { alias: existing.vars.q! },
    };
    const incoming = buildCollection(
      "C",
      ["M"],
      [
        { name: "p", type: "color", values: {} },
        { name: "q", type: "color", values: {} },
      ],
    );
    const inMode = incoming.collection.defaultModeId;
    incoming.collection.variables[incoming.vars.p!]!.values = {
      [inMode]: { alias: incoming.vars.q! },
    };
    incoming.collection.variables[incoming.vars.q!]!.values = {
      [inMode]: { alias: incoming.vars.p! },
    };
    const plan = planImport(
      tokenSetOf(existing.collection),
      tokenSetOf(incoming.collection),
      "overwrite",
    );
    expect(plan.entries.filter((e) => e.reason === "alias_cycle").length).toBeGreaterThan(0);
    const merged = Object.values(plan.tokens.collections)[0]!;
    const q = Object.values(merged.variables).find((v) => v.name === "q")!;
    expect(Object.values(q.values)).toEqual(["#222222"]);
  });

  it("reverts only the modes of an alias that close the cycle, formed by the merge alone", () => {
    const existing = buildCollection(
      "C",
      ["light", "dark"],
      [
        { name: "a", type: "color", values: { light: "#111111", dark: "#222222" } },
        { name: "b", type: "color", values: { light: "#333333", dark: "#444444" } },
      ],
    );
    const { light, dark } = existing.modes;
    // Existing: b aliases a in light only.
    existing.collection.variables[existing.vars.b!]!.values[light!] = { alias: existing.vars.a! };
    const incoming = buildCollection(
      "C",
      ["light", "dark"],
      [
        { name: "a", type: "color", values: {} },
        { name: "b", type: "color", values: {} },
      ],
    );
    // Incoming: a aliases b in both modes (not cyclic on its own).
    incoming.collection.variables[incoming.vars.a!]!.values = {
      [incoming.modes.light!]: { alias: incoming.vars.b! },
      [incoming.modes.dark!]: { alias: incoming.vars.b! },
    };
    const plan = planImport(
      tokenSetOf(existing.collection),
      tokenSetOf(incoming.collection),
      "overwrite",
    );
    expect(plan.entries.find((e) => e.variable === "a")?.reason).toBe("alias_cycle");
    const merged = Object.values(plan.tokens.collections)[0]!;
    const a = Object.values(merged.variables).find((v) => v.name === "a")!;
    const b = Object.values(merged.variables).find((v) => v.name === "b")!;
    expect(a.values[light!]).toBe("#111111");
    expect(a.values[dark!]).toEqual({ alias: b.id });
  });
});

describe("color edge cases and crash paths", () => {
  it("normalizes hues on export and import", () => {
    expect(cssToDtcgColor("hsl(-90 50% 50%)")).toEqual({
      colorSpace: "hsl",
      components: [270, 50, 50],
    });
    expect(cssToDtcgColor("hsl(450deg 50% 50%)")?.components[0]).toBe(90);
    expect(cssToDtcgColor("oklch(0.5 0.1 -30)")?.components[2]).toBe(330);
    expect(dtcgColorToCss({ colorSpace: "hsl", components: [-90, 50, 50] })).toBe(
      "hsl(270 50% 50%)",
    );
    expect(dtcgColorToCss({ colorSpace: "lch", components: [50, 20, 400] })).toBe("lch(50 20 40)");
    expect(dtcgColorToCss({ colorSpace: "hwb", components: [-120, 0, 0] })).toBe(
      dtcgColorToCss({ colorSpace: "hwb", components: [240, 0, 0] }),
    );
  });

  it("treats none components as 0 without a hex fallback", () => {
    expect(dtcgColorToCss({ colorSpace: "hsl", components: ["none", 0, 50] })).toBe(
      "hsl(0 0% 50%)",
    );
    expect(dtcgColorToCss({ colorSpace: "srgb", components: ["none", 0, 1] })).toBe("#0000ff");
    const { tokens, issues } = importDtcg([
      {
        name: "g.json",
        content: {
          gray: { $type: "color", $value: { colorSpace: "hsl", components: ["none", 0, 50] } },
        },
      },
    ]);
    expect(issues).toEqual([]);
    expect(Object.values(Object.values(tokens.collections)[0]!.variables)[0]?.values).toBeDefined();
  });

  it("resolves an alias chain inserted source-first", () => {
    const content: Record<string, unknown> = {};
    for (let i = 3000; i > 0; i -= 1) content[`t${i}`] = { $value: `{t${i - 1}}` };
    content.t0 = { $value: "#abc" };
    const { tokens, issues } = importDtcg([{ name: "chain.json", content }]);
    expect(issues).toEqual([]);
    expect(Object.keys(Object.values(tokens.collections)[0]!.variables)).toHaveLength(3001);
  });

  it("reports malformed scopes without throwing", () => {
    const scopes = [{ toString: 1 }, null, ["x"], 5, "fill", "nope"];
    const { tokens, issues } = importDtcg([
      {
        name: "s.json",
        content: JSON.parse(
          JSON.stringify({
            a: { $type: "color", $value: "#fff", $extensions: { "com.virta": { scopes } } },
          }),
        ),
      },
    ]);
    expect(issues.filter((i) => i.code === "unknown_scope")).toHaveLength(5);
    expect(Object.values(Object.values(tokens.collections)[0]!.variables)[0]?.scopes).toEqual([
      "fill",
    ]);
  });
});
