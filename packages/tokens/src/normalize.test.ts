import { describe, expect, it } from "vitest";
import { normalizeTokenSet } from "./normalize";
import { buildCollection, emptyTokenSet, tokenSetOf } from "./test-utils";
import { analyzeAliases, indexVariables } from "./values";

describe("normalizeTokenSet", () => {
  it("keeps a valid token set unchanged", () => {
    const { collection } = buildCollection(
      "Theme",
      ["light", "dark"],
      [{ name: "a", type: "color", values: { light: "#fff", dark: "#000" } }],
    );
    const set = tokenSetOf(collection);
    expect(normalizeTokenSet(set)).toEqual({ tokens: set, issues: [] });
  });

  it("leaves out and reports invalid collections, modes, variables and styles", () => {
    const { collection } = buildCollection(
      "Theme",
      ["light"],
      [{ name: "a", type: "color", values: { light: "#fff" } }],
    );
    const raw = {
      ...tokenSetOf(collection),
      textStyles: { badstyle0001: { id: "badstyle0001", name: "T" } },
    } as Record<string, unknown>;
    const collections = raw.collections as Record<string, unknown>;
    collections["badcollect01"] = { id: "badcollect01", name: 3 };
    (collection.modes as unknown[]).push({ id: "x" });
    (collection.variables as Record<string, unknown>)["badvariable1"] = {
      id: "badvariable1",
      name: "b",
      type: "number",
      values: { [collection.defaultModeId]: "not a number" },
    };
    const { tokens, issues } = normalizeTokenSet(raw);
    expect(Object.keys(tokens.collections)).toEqual([collection.id]);
    expect(tokens.collections[collection.id]?.modes).toHaveLength(1);
    expect(Object.keys(tokens.collections[collection.id]?.variables ?? {})).toHaveLength(1);
    expect(tokens.textStyles).toEqual({});
    expect(issues).toEqual([
      { code: "invalid_entry", path: ["collections", collection.id, "modes", "1"] },
      { code: "invalid_entry", path: ["collections", collection.id, "variables", "badvariable1"] },
      { code: "invalid_entry", path: ["collections", "badcollect01"] },
      { code: "invalid_entry", path: ["textStyles", "badstyle0001"] },
    ]);
  });

  it("restores a live default mode and keeps the first of duplicate mode ids", () => {
    const { collection, modes } = buildCollection(
      "Theme",
      ["light", "dark"],
      [{ name: "a", type: "color", values: { light: "#fff", dark: "#000" } }],
    );
    collection.modes.push({ id: modes.dark!, name: "Dark again" });
    collection.modes.shift();
    const { tokens, issues } = normalizeTokenSet(tokenSetOf(collection));
    expect(tokens.collections[collection.id]).toMatchObject({
      modes: [{ id: modes.dark, name: "dark" }],
      defaultModeId: modes.dark,
    });
    expect(issues).toEqual([
      { code: "missing_default_mode", collection: collection.id, mode: modes.dark },
    ]);
  });

  it("synthesizes a deterministic default mode for a collection left without modes", () => {
    const { collection } = buildCollection("Theme", ["light"], []);
    collection.modes.length = 0;
    const { tokens, issues } = normalizeTokenSet(tokenSetOf(collection));
    expect(tokens.collections[collection.id]).toMatchObject({
      modes: [{ id: collection.id, name: "Mode 1" }],
      defaultModeId: collection.id,
    });
    expect(issues).toEqual([
      { code: "collection_without_modes", collection: collection.id, mode: collection.id },
    ]);
  });

  it("replaces a default mode id that is not even a valid id", () => {
    const { collection, modes } = buildCollection("Theme", ["light"], []);
    (collection as Record<string, unknown>).defaultModeId = null;
    const { tokens, issues } = normalizeTokenSet(tokenSetOf(collection));
    expect(tokens.collections[collection.id]?.defaultModeId).toBe(modes.light);
    expect(issues).toEqual([
      { code: "missing_default_mode", collection: collection.id, mode: modes.light },
    ]);
  });

  it("breaks alias cycles so the normalized alias graph is acyclic, and reports them", () => {
    const { collection, vars } = buildCollection(
      "C",
      ["light", "dark"],
      [
        { name: "a", type: "color", values: { light: "#111", dark: "#222" } },
        { name: "b", type: "color", values: { light: "#333", dark: "#444" } },
      ],
    );
    const light = collection.defaultModeId;
    collection.variables[vars.a!]!.values[light] = { alias: vars.b! };
    collection.variables[vars.b!]!.values[light] = { alias: vars.a! };
    const input = tokenSetOf(collection);
    const { tokens, issues } = normalizeTokenSet(input);
    expect(issues).toEqual([{ code: "alias_cycle", variables: [vars.a!, vars.b!].sort() }]);
    expect(analyzeAliases(indexVariables(tokens)).issues).toEqual([]);
    expect(Object.values(tokens.collections[collection.id]!.variables[vars.a!]!.values)).toEqual([
      "#222",
    ]);
    expect(input.collections[collection.id]?.variables[vars.a!]?.values[light]).toEqual({
      alias: vars.b,
    });
    expect(normalizeTokenSet(input, { breakCycles: false }).issues).toEqual([]);
  });

  it("reads effects in order, drops the effects past the cap and reports them", () => {
    const id = "effectstyle1";
    const blur = (radius: number, order: number) => ({ type: "layer-blur", radius, order });
    const effects = Array.from({ length: 66 }, (_, i) => blur(i, 100 - i));
    const { tokens, issues } = normalizeTokenSet({
      ...emptyTokenSet(),
      effectStyles: { [id]: { id, name: "Many", effects } },
    });
    const read = tokens.effectStyles[id as never]?.effects ?? [];
    expect(read).toHaveLength(64);
    expect(read[0]).toEqual({ type: "layer-blur", radius: 65 });
    expect(read.at(-1)).toEqual({ type: "layer-blur", radius: 2 });
    expect(issues).toEqual([{ code: "too_many_effects", style: id, dropped: 2 }]);
  });

  it("reads a missing or malformed token set as empty", () => {
    expect(normalizeTokenSet(undefined)).toEqual({ tokens: emptyTokenSet(), issues: [] });
    expect(normalizeTokenSet({ collections: [] }).issues).toEqual([
      { code: "invalid_entry", path: ["collections"] },
    ]);
  });
});
