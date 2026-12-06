import { describe, expect, it } from "vitest";
import { generateTokenCss } from "../generate-css";
import { planImport } from "../import-merge";
import { hasErrors, MAX_IMPORT_CHARS } from "../import-shared";
import { isAlias } from "../values";
import fixtureJson from "./fixtures/variables-local.json";
import { importFigmaVariables } from "./import-json";
import type { TokenSet, Variable } from "@virta/schema";

const fixture = fixtureJson as FigmaFixture;

type FigmaFixture = { meta: { variables: Record<string, unknown> } } & Record<string, unknown>;

function byName(tokens: TokenSet): Record<string, { variable: Variable }> {
  const out: Record<string, { variable: Variable }> = {};
  for (const collection of Object.values(tokens.collections)) {
    for (const variable of Object.values(collection.variables)) {
      out[`${collection.name}/${variable.name}`] = { variable };
    }
  }
  return out;
}

describe("importFigmaVariables", () => {
  it("imports collections, modes, variables and cross-collection aliases", () => {
    const { tokens, issues } = importFigmaVariables(fixture);
    expect(issues.filter((i) => i.code === "unsupported_item").map((i) => i.path)).toEqual([
      "Library",
      "lib/color",
    ]);
    expect(hasErrors(issues)).toBe(false);
    const collections = Object.values(tokens.collections);
    expect(collections.map((c) => c.name)).toEqual(["Primitives", "Theme"]);
    const theme = collections.find((c) => c.name === "Theme")!;
    expect(theme.modes.map((m) => m.name)).toEqual(["Light", "Dark"]);
    expect(theme.defaultModeId).toBe(theme.modes[0]?.id);

    const vars = byName(tokens);
    const [light, dark] = theme.modes.map((m) => m.id);
    expect(vars["Primitives/color/blue/500"]?.variable.values).toMatchObject({});
    expect(Object.values(vars["Primitives/color/blue/500"]!.variable.values)).toEqual(["#2a5bd7"]);
    expect(vars["Primitives/color/blue/500"]?.variable.description).toBe("Brand blue");
    expect(vars["Primitives/color/blue/500"]?.variable.scopes).toBeUndefined();
    expect(vars["Theme/color/bg"]?.variable.values[light!]).toBe("#ffffff");
    expect(vars["Theme/color/bg"]?.variable.values[dark!]).toBe("#00000080");
    const accent = vars["Theme/color/accent"]!.variable;
    expect(accent.values[light!]).toEqual({
      alias: vars["Primitives/color/blue/500"]!.variable.id,
    });
    expect(accent.values[dark!]).toBe("#ff0000");
    expect(vars["Theme/flag/beta"]?.variable.type).toBe("boolean");
    expect(vars["Theme/label/title"]?.variable.values[dark!]).toBe("Ciao");
    expect(isAlias(accent.values[light!])).toBe(true);
  });

  it("maps scopes, ignoring unknown ones with a warning", () => {
    const { tokens, issues } = importFigmaVariables(fixture);
    const vars = byName(tokens);
    expect(vars["Primitives/space/4"]?.variable.scopes).toEqual(["gap", "size"]);
    expect(vars["Primitives/space/4"]?.variable.hiddenFromPublishing).toBe(true);
    expect(vars["Theme/color/bg"]?.variable.scopes).toEqual(["fill"]);
    const warnings = issues.filter((i) => i.code === "unknown_scope");
    expect(warnings.map((w) => w.detail)).toEqual(["MADE_UP_SCOPE", "TEXT_CONTENT"]);
    expect(warnings.every((w) => w.severity === "warning")).toBe(true);
  });

  it("generates valid CSS from the imported tokens", () => {
    const { tokens } = importFigmaVariables(JSON.stringify(fixture));
    const { css, issues } = generateTokenCss(tokens);
    expect(issues).toEqual([]);
    expect(css).toContain("--color-blue-500: #2a5bd7;");
    expect(css).toContain("--space-4: 16px;");
    expect(css).toContain('[data-mode-theme="dark"]');
  });

  it("accepts the payload without the meta wrapper", () => {
    const { tokens, issues } = importFigmaVariables(fixture.meta);
    expect(hasErrors(issues)).toBe(false);
    expect(Object.keys(tokens.collections)).toHaveLength(2);
  });

  it("reports aliases to variables outside the file and unsupported types", () => {
    const content = JSON.parse(JSON.stringify(fixture)) as typeof fixture;
    const variables = content.meta.variables;
    variables["VariableID:2:6"] = {
      id: "VariableID:2:6",
      name: "color/remote",
      variableCollectionId: "VariableCollectionId:2:1",
      resolvedType: "COLOR",
      valuesByMode: { "2:0": { type: "VARIABLE_ALIAS", id: "VariableID:other/1:1" } },
    };
    variables["VariableID:2:7"] = {
      id: "VariableID:2:7",
      name: "weird",
      variableCollectionId: "VariableCollectionId:2:1",
      resolvedType: "VECTOR",
      valuesByMode: { "2:0": 1 },
    };
    const { tokens, issues } = importFigmaVariables(content);
    const codes = issues.map((i) => i.code);
    expect(codes).toContain("unknown_alias_target");
    expect(codes).toContain("unsupported_type");
    expect(byName(tokens)["Theme/color/remote"]).toBeUndefined();
    expect(byName(tokens)["Theme/color/bg"]).toBeDefined();
  });

  it("breaks alias cycles and reports them", () => {
    const cycle = {
      variableCollections: {
        c: { id: "c", name: "C", modes: [{ modeId: "m", name: "M" }], defaultModeId: "m" },
      },
      variables: {
        a: {
          id: "a",
          name: "a",
          variableCollectionId: "c",
          resolvedType: "FLOAT",
          valuesByMode: { m: { type: "VARIABLE_ALIAS", id: "b" } },
        },
        b: {
          id: "b",
          name: "b",
          variableCollectionId: "c",
          resolvedType: "FLOAT",
          valuesByMode: { m: { type: "VARIABLE_ALIAS", id: "a" } },
        },
        ok: {
          id: "ok",
          name: "ok",
          variableCollectionId: "c",
          resolvedType: "FLOAT",
          valuesByMode: { m: 1 },
        },
      },
    };
    const { tokens, issues } = importFigmaVariables(cycle);
    expect(issues.some((i) => i.code === "alias_cycle")).toBe(true);
    expect(Object.keys(byName(tokens))).toEqual(["C/ok"]);
  });

  it("rejects non-Figma input, Figma errors, huge and hostile files", () => {
    expect(importFigmaVariables("nope").issues[0]?.code).toBe("invalid_json");
    expect(importFigmaVariables({ error: true, status: 403 }).issues[0]?.code).toBe(
      "invalid_structure",
    );
    expect(importFigmaVariables([]).issues[0]?.code).toBe("invalid_structure");
    expect(importFigmaVariables(" ".repeat(MAX_IMPORT_CHARS + 1)).issues[0]?.code).toBe(
      "file_too_large",
    );
    let json = "1";
    for (let i = 0; i < 50_000; i += 1) json = `{"a":${json}}`;
    expect(importFigmaVariables(json).issues[0]?.code).toBe("too_deep");
  });

  it("does not pollute prototypes through ids", () => {
    const json =
      '{"variableCollections":{"__proto__":{"id":"x"},"c":{"id":"c","name":"C","modes":[{"modeId":"m","name":"M"}],"defaultModeId":"m"}},' +
      '"variables":{"__proto__":{"polluted":true},"v":{"id":"v","name":"v","variableCollectionId":"c","resolvedType":"BOOLEAN","valuesByMode":{"__proto__":true,"m":true}}}}';
    const { tokens, issues } = importFigmaVariables(json);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(hasErrors(issues)).toBe(false);
    expect(Object.keys(byName(tokens))).toEqual(["C/v"]);
  });

  it("merges into an existing set with a preview", () => {
    const first = importFigmaVariables(fixture).tokens;
    const again = importFigmaVariables(fixture).tokens;
    const plan = planImport(first, again, "overwrite");
    expect(plan.entries.every((e) => e.status === "unchanged" || e.status === "changed")).toBe(
      true,
    );
    expect(plan.entries.some((e) => e.status === "added")).toBe(false);
  });
});
