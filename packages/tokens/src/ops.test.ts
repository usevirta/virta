import {
  ConflictError,
  ValidationError,
  createProjectDoc,
  projectDoc,
  projectDocToJSON,
  type CollectionId,
  type ModeId,
  type ProjectDocAccessor,
  type ProjectSettings,
  type StyleId,
  type VarId,
} from "@virta/schema";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { generateTokenCss } from "./generate-css";
import { readTokenSet } from "./normalize";
import {
  addMode,
  createCollection,
  createEffectStyle,
  createGridStyle,
  createTextStyle,
  createVariable,
  deleteCollection,
  deleteEffectStyle,
  deleteGridStyle,
  deleteMode,
  deleteTextStyle,
  deleteVariable,
  duplicateCollection,
  renameCollection,
  renameMode,
  renameVariable,
  setAlias,
  setCssName,
  setDefaultMode,
  setDescription,
  setHiddenFromPublishing,
  setScopes,
  setValue,
  updateEffectStyle,
  updateGridStyle,
  updateTextStyle,
} from "./ops";
import { generateStylesCss } from "./styles";
import { analyzeAliases, indexVariables } from "./values";

const settings: ProjectSettings = {
  breakpoints: [{ id: "desktop", name: "Desktop", width: 1280 }],
  defaultBreakpointId: "desktop",
  visualEditor: { writeTailwind: false },
};

function newProject() {
  const doc = createProjectDoc({ settings, libraryPrefix: "v" }, "system");
  return { doc, project: projectDoc(doc) };
}

function tokens(project: ProjectDocAccessor) {
  return projectDocToJSON(project.doc).tokens;
}

function setup() {
  const { doc, project } = newProject();
  const { collectionId, modeId } = createCollection(project, { name: "Theme" }, "user");
  return { doc, project, collectionId, modeId };
}

function sync(a: Y.Doc, b: Y.Doc) {
  const toB = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
  const toA = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
  Y.applyUpdate(b, toB);
  Y.applyUpdate(a, toA);
}

function code(fn: () => unknown): unknown {
  try {
    fn();
  } catch (error) {
    if (error instanceof ValidationError) return error.issues[0]?.code;
    if (error instanceof Error && "code" in error) return error.code;
    throw error;
  }
  return undefined;
}

describe("collections", () => {
  it("creates, renames and deletes", () => {
    const { project, collectionId, modeId } = setup();
    const created = tokens(project).collections[collectionId];
    expect(created).toMatchObject({ name: "Theme", defaultModeId: modeId, variables: {} });
    expect(created?.modes).toEqual([{ id: modeId, name: "Mode 1" }]);

    renameCollection(project, collectionId, "Colors", "user");
    expect(tokens(project).collections[collectionId]?.name).toBe("Colors");

    deleteCollection(project, collectionId, "user");
    expect(tokens(project).collections).toEqual({});
  });

  it("rejects empty and duplicate names and unknown ids", () => {
    const { project, collectionId } = setup();
    expect(code(() => createCollection(project, { name: "  " }, "user"))).toBe("empty_name");
    expect(code(() => createCollection(project, { name: "theme" }, "user"))).toBe("conflict");
    expect(code(() => renameCollection(project, "nonexistent1" as CollectionId, "x", "user"))).toBe(
      "not_found",
    );
    expect(() => renameCollection(project, collectionId, "Theme", "user")).not.toThrow();
  });

  it("deleting a collection reports and requires force for outside dependents", () => {
    const { project, collectionId } = setup();
    const base = createVariable(
      project,
      collectionId,
      { name: "color/blue", type: "color" },
      "user",
    );
    const other = createCollection(project, { name: "Semantic" }, "user");
    const alias = createVariable(
      project,
      other.collectionId,
      { name: "color/primary", type: "color" },
      "user",
    );
    setAlias(project, other.collectionId, alias.id, other.modeId, base.id, "user");

    let error: unknown;
    try {
      deleteCollection(project, collectionId, "user");
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConflictError);
    expect(tokens(project).collections[collectionId]).toBeDefined();

    deleteCollection(project, collectionId, "user", { force: true });
    expect(tokens(project).collections[other.collectionId]?.variables[alias.id]?.values).toEqual({
      [other.modeId]: "#000000",
    });
  });
});

describe("duplicateCollection", () => {
  it("creates new ids and remaps internal aliases, keeping external ones", () => {
    const { project, collectionId, modeId } = setup();
    const dark = addMode(project, collectionId, "Dark", "user");
    const blue = createVariable(
      project,
      collectionId,
      { name: "color/blue", type: "color", values: { [modeId]: "#00f", [dark]: "#33f" } },
      "user",
    );
    const primary = createVariable(
      project,
      collectionId,
      { name: "color/primary", type: "color" },
      "user",
    );
    setAlias(project, collectionId, primary.id, modeId, blue.id, "user");
    const external = createCollection(project, { name: "External" }, "user");
    const ext = createVariable(
      project,
      external.collectionId,
      { name: "color/ext", type: "color" },
      "user",
    );
    const mixed = createVariable(
      project,
      collectionId,
      { name: "color/mixed", type: "color" },
      "user",
    );
    setAlias(project, collectionId, mixed.id, modeId, ext.id, "user");

    const copyId = duplicateCollection(project, collectionId, "user");
    const all = tokens(project).collections;
    const original = all[collectionId]!;
    const copy = all[copyId]!;

    expect(copyId).not.toBe(collectionId);
    expect(copy.name).toBe("Theme copy");
    expect(copy.modes.map((m) => m.name)).toEqual(["Mode 1", "Dark"]);
    expect(
      copy.modes.map((m) => m.id).filter((id) => original.modes.some((m) => m.id === id)),
    ).toEqual([]);
    expect(copy.modes.some((m) => m.id === copy.defaultModeId)).toBe(true);

    const copyVars = Object.values(copy.variables);
    expect(copyVars).toHaveLength(3);
    for (const variable of copyVars) expect(original.variables[variable.id]).toBeUndefined();

    const copyBlue = copyVars.find((v) => v.name === "color/blue")!;
    const copyPrimary = copyVars.find((v) => v.name === "color/primary")!;
    const copyMixed = copyVars.find((v) => v.name === "color/mixed")!;
    expect(Object.values(copyBlue.values)).toEqual(["#00f", "#33f"]);
    expect(copyPrimary.values[copy.defaultModeId]).toEqual({ alias: copyBlue.id });
    expect(copyMixed.values[copy.defaultModeId]).toEqual({ alias: ext.id });
    expect(original.variables[primary.id]?.values[modeId]).toEqual({ alias: blue.id });
  });

  it("numbers repeated copies and accepts a name", () => {
    const { project, collectionId } = setup();
    const first = duplicateCollection(project, collectionId, "user");
    const second = duplicateCollection(project, collectionId, "user");
    const named = duplicateCollection(project, collectionId, "user", { name: "Mine" });
    const names = [first, second, named].map((id) => tokens(project).collections[id]?.name);
    expect(names).toEqual(["Theme copy", "Theme copy 2", "Mine"]);
  });
});

describe("modes", () => {
  it("adds a mode copying default values, renames and sets the default", () => {
    const { project, collectionId, modeId } = setup();
    const v = createVariable(
      project,
      collectionId,
      { name: "n", type: "number", values: { [modeId]: 4 } },
      "user",
    );
    const dark = addMode(project, collectionId, "Dark", "user");
    expect(tokens(project).collections[collectionId]?.variables[v.id]?.values[dark]).toBe(4);

    renameMode(project, collectionId, dark, "Night", "user");
    expect(tokens(project).collections[collectionId]?.modes.map((m) => m.name)).toEqual([
      "Mode 1",
      "Night",
    ]);
    expect(code(() => renameMode(project, collectionId, dark, "Mode 1", "user"))).toBe("conflict");
    expect(code(() => addMode(project, collectionId, "Night", "user"))).toBe("conflict");

    setDefaultMode(project, collectionId, dark, "user");
    expect(tokens(project).collections[collectionId]?.defaultModeId).toBe(dark);
    expect(
      code(() => setDefaultMode(project, collectionId, "nomodenomode" as ModeId, "user")),
    ).toBe("not_found");
  });

  it("deletes a mode with its values and reassigns the default; keeps at least one mode", () => {
    const { project, collectionId, modeId } = setup();
    const v = createVariable(project, collectionId, { name: "n", type: "number" }, "user");
    const dark = addMode(project, collectionId, "Dark", "user");

    deleteMode(project, collectionId, modeId, "user");
    const collection = tokens(project).collections[collectionId]!;
    expect(collection.modes.map((m) => m.id)).toEqual([dark]);
    expect(collection.defaultModeId).toBe(dark);
    expect(Object.keys(collection.variables[v.id]!.values)).toEqual([dark]);

    expect(code(() => deleteMode(project, collectionId, dark, "user"))).toBe("last_mode");
    expect(code(() => deleteMode(project, collectionId, modeId, "user"))).toBe("not_found");
  });
});

describe("variables", () => {
  it("creates with defaults per mode and validates", () => {
    const { project, collectionId, modeId } = setup();
    const dark = addMode(project, collectionId, "Dark", "user");
    const v = createVariable(
      project,
      collectionId,
      {
        name: "radius/md",
        type: "number",
        values: { [modeId]: 8 },
        scopes: ["radius"],
        description: "Medium",
      },
      "user",
    );
    expect(tokens(project).collections[collectionId]?.variables[v.id]).toEqual({
      id: v.id,
      name: "radius/md",
      type: "number",
      values: { [modeId]: 8, [dark]: 0 },
      scopes: ["radius"],
      description: "Medium",
    });
    expect(
      code(() =>
        createVariable(project, collectionId, { name: "Radius/MD", type: "number" }, "user"),
      ),
    ).toBe("conflict");
    expect(
      code(() => createVariable(project, collectionId, { name: "a//b", type: "color" }, "user")),
    ).toBe("invalid_name");
    expect(
      code(() =>
        createVariable(
          project,
          collectionId,
          { name: "x", type: "boolean", values: { [modeId]: "yes" as never } },
          "user",
        ),
      ),
    ).toBe("type_mismatch");
  });

  it("renames with hierarchical names", () => {
    const { project, collectionId } = setup();
    const a = createVariable(project, collectionId, { name: "color/a", type: "color" }, "user");
    createVariable(project, collectionId, { name: "color/b", type: "color" }, "user");
    renameVariable(project, collectionId, a.id, "brand/color/a", "user");
    expect(tokens(project).collections[collectionId]?.variables[a.id]?.name).toBe("brand/color/a");
    expect(code(() => renameVariable(project, collectionId, a.id, "color/b", "user"))).toBe(
      "conflict",
    );
    expect(code(() => renameVariable(project, collectionId, a.id, "/x", "user"))).toBe(
      "invalid_name",
    );
  });

  it("sets values with type checking", () => {
    const { project, collectionId, modeId } = setup();
    const v = createVariable(project, collectionId, { name: "n", type: "number" }, "user");
    setValue(project, collectionId, v.id, modeId, 12, "user");
    expect(tokens(project).collections[collectionId]?.variables[v.id]?.values[modeId]).toBe(12);
    expect(code(() => setValue(project, collectionId, v.id, modeId, "12", "user"))).toBe(
      "type_mismatch",
    );
    expect(
      code(() => setValue(project, collectionId, v.id, "nomodenomode" as ModeId, 1, "user")),
    ).toBe("not_found");
  });

  it("sets scopes, description, cssName and hiddenFromPublishing and clears them", () => {
    const { project, collectionId } = setup();
    const v = createVariable(project, collectionId, { name: "n", type: "number" }, "user");
    const read = () => tokens(project).collections[collectionId]?.variables[v.id];

    setScopes(project, collectionId, v.id, ["gap", "gap", "spacing"], "user");
    setDescription(project, collectionId, v.id, "Spacing", "user");
    setCssName(project, collectionId, v.id, "space", "user");
    setHiddenFromPublishing(project, collectionId, v.id, true, "user");
    expect(read()).toMatchObject({
      scopes: ["gap", "spacing"],
      description: "Spacing",
      cssName: "--space",
      hiddenFromPublishing: true,
    });

    setScopes(project, collectionId, v.id, undefined, "user");
    setDescription(project, collectionId, v.id, undefined, "user");
    setCssName(project, collectionId, v.id, undefined, "user");
    setHiddenFromPublishing(project, collectionId, v.id, false, "user");
    expect(read()).not.toHaveProperty("scopes");
    expect(read()).not.toHaveProperty("description");
    expect(read()).not.toHaveProperty("cssName");
    expect(read()).not.toHaveProperty("hiddenFromPublishing");

    expect(code(() => setCssName(project, collectionId, v.id, "bad name;", "user"))).toBe(
      "invalid_css_name",
    );
    expect(
      code(() => setScopes(project, collectionId, v.id, ["nope" as never], "user")),
    ).toBeDefined();
  });
});

describe("aliases", () => {
  function three() {
    const { project, collectionId, modeId } = setup();
    const make = (name: string, type: "color" | "number" = "color") =>
      createVariable(project, collectionId, { name, type }, "user");
    return {
      project,
      collectionId,
      modeId,
      a: make("a"),
      b: make("b"),
      c: make("c"),
      n: make("n", "number"),
    };
  }

  it("sets an alias and a literal replaces it", () => {
    const { project, collectionId, modeId, a, b } = three();
    setAlias(project, collectionId, a.id, modeId, b.id, "user");
    const read = () => tokens(project).collections[collectionId]?.variables[a.id]?.values[modeId];
    expect(read()).toEqual({ alias: b.id });
    setValue(project, collectionId, a.id, modeId, "#fff", "user");
    expect(read()).toBe("#fff");
  });

  it("rejects self, direct and indirect cycles", () => {
    const { project, collectionId, modeId, a, b, c } = three();
    expect(code(() => setAlias(project, collectionId, a.id, modeId, a.id, "user"))).toBe(
      "alias_cycle",
    );
    setAlias(project, collectionId, a.id, modeId, b.id, "user");
    expect(code(() => setAlias(project, collectionId, b.id, modeId, a.id, "user"))).toBe(
      "alias_cycle",
    );
    setAlias(project, collectionId, b.id, modeId, c.id, "user");
    expect(code(() => setAlias(project, collectionId, c.id, modeId, a.id, "user"))).toBe(
      "alias_cycle",
    );
    expect(tokens(project).collections[collectionId]?.variables[c.id]?.values[modeId]).toBe(
      "#000000",
    );
  });

  it("rejects cycles that cross modes and collections", () => {
    const { project, collectionId, modeId, a } = three();
    const other = createCollection(project, { name: "Other" }, "user");
    const x = createVariable(project, other.collectionId, { name: "x", type: "color" }, "user");
    setAlias(project, other.collectionId, x.id, other.modeId, a.id, "user");
    expect(code(() => setAlias(project, collectionId, a.id, modeId, x.id, "user"))).toBe(
      "alias_cycle",
    );
  });

  it("rejects type mismatches and unknown targets", () => {
    const { project, collectionId, modeId, a, n } = three();
    expect(code(() => setAlias(project, collectionId, a.id, modeId, n.id, "user"))).toBe(
      "type_mismatch",
    );
    expect(
      code(() => setAlias(project, collectionId, a.id, modeId, "missingvar01" as VarId, "user")),
    ).toBe("not_found");
  });
});

describe("deleteVariable", () => {
  function chain() {
    const { project, collectionId, modeId } = setup();
    const base = createVariable(
      project,
      collectionId,
      { name: "base", type: "color", values: { [modeId]: "#123456" } },
      "user",
    );
    const mid = createVariable(project, collectionId, { name: "mid", type: "color" }, "user");
    const top = createVariable(project, collectionId, { name: "top", type: "color" }, "user");
    setAlias(project, collectionId, mid.id, modeId, base.id, "user");
    setAlias(project, collectionId, top.id, modeId, mid.id, "user");
    return { project, collectionId, modeId, base, mid, top };
  }

  it("deletes an unused variable and reports no dependents", () => {
    const { project, collectionId, top } = chain();
    const dependents = deleteVariable(project, collectionId, top.id, "user");
    expect(dependents).toEqual({ variables: [], styles: [] });
    expect(tokens(project).collections[collectionId]?.variables[top.id]).toBeUndefined();
  });

  it("refuses without force, listing the dependents", () => {
    const { project, collectionId, modeId, base, mid } = chain();
    let error: unknown;
    try {
      deleteVariable(project, collectionId, base.id, "user");
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).details).toEqual({
      dependents: {
        variables: [{ collectionId, variableId: mid.id, modeId, target: base.id }],
        styles: [],
      },
    });
    expect(tokens(project).collections[collectionId]?.variables[base.id]).toBeDefined();
  });

  it("with force, detaches dependents to the resolved literal", () => {
    const { project, collectionId, modeId, base, mid, top } = chain();
    deleteVariable(project, collectionId, mid.id, "user", { force: true });
    const variables = tokens(project).collections[collectionId]!.variables;
    expect(variables[mid.id]).toBeUndefined();
    expect(variables[top.id]?.values[modeId]).toBe("#123456");
    expect(variables[base.id]).toBeDefined();
  });

  it("counts style bindings as dependents and detaches them with force", () => {
    const { project, collectionId, modeId } = setup();
    const size = createVariable(
      project,
      collectionId,
      { name: "size", type: "number", values: { [modeId]: 18 } },
      "user",
    );
    const style = createTextStyle(
      project,
      {
        name: "Body",
        fontFamily: "serif",
        fontWeight: 400,
        fontSize: { var: size.id },
        lineHeight: 1.5,
        letterSpacing: 0,
      },
      "user",
    );
    let error: unknown;
    try {
      deleteVariable(project, collectionId, size.id, "user");
    } catch (e) {
      error = e;
    }
    expect((error as ConflictError).details).toEqual({
      dependents: {
        variables: [],
        styles: [{ kind: "text", styleId: style.id, field: "fontSize", target: size.id }],
      },
    });
    deleteVariable(project, collectionId, size.id, "user", { force: true });
    expect(tokens(project).textStyles[style.id]?.fontSize).toBe(18);
  });
});

describe("text styles", () => {
  const input = {
    name: "Heading/1",
    fontFamily: "Inter",
    fontWeight: 700,
    fontSize: 32,
    lineHeight: 1.2 as number | string,
    letterSpacing: 0,
  };

  it("creates, updates single fields and deletes", () => {
    const { project } = setup();
    const style = createTextStyle(project, input, "user");
    expect(tokens(project).textStyles[style.id]).toEqual({ ...input, id: style.id });

    updateTextStyle(project, style.id, { fontSize: 40, textTransform: "uppercase" }, "user");
    expect(tokens(project).textStyles[style.id]).toMatchObject({
      fontSize: 40,
      textTransform: "uppercase",
      fontWeight: 700,
    });
    updateTextStyle(project, style.id, { textTransform: undefined }, "user");
    expect(tokens(project).textStyles[style.id]).not.toHaveProperty("textTransform");

    deleteTextStyle(project, style.id, "user");
    expect(tokens(project).textStyles).toEqual({});
  });

  it("validates names, bindings and unknown ids", () => {
    const { project, collectionId, modeId } = setup();
    createTextStyle(project, input, "user");
    expect(code(() => createTextStyle(project, { ...input, name: "heading 1" }, "user"))).toBe(
      "conflict",
    );
    expect(code(() => createTextStyle(project, { ...input, name: "!!!" }, "user"))).toBe(
      "invalid_name",
    );
    expect(
      code(() =>
        createTextStyle(
          project,
          { ...input, name: "B", fontSize: { var: "missingvar01" as VarId } },
          "user",
        ),
      ),
    ).toBe("missing_variable");
    const color = createVariable(
      project,
      collectionId,
      { name: "c", type: "color", values: { [modeId]: "#fff" } },
      "user",
    );
    expect(
      code(() =>
        createTextStyle(project, { ...input, name: "B", fontSize: { var: color.id } }, "user"),
      ),
    ).toBe("type_mismatch");
    expect(code(() => updateTextStyle(project, "nostylenosty" as StyleId, {}, "user"))).toBe(
      "not_found",
    );
    expect(code(() => deleteTextStyle(project, "nostylenosty" as StyleId, "user"))).toBe(
      "not_found",
    );
  });
});

describe("effect and grid styles", () => {
  it("covers effect style CRUD", () => {
    const { project, collectionId, modeId } = setup();
    const color = createVariable(
      project,
      collectionId,
      { name: "shadow", type: "color", values: { [modeId]: "#000" } },
      "user",
    );
    const style = createEffectStyle(
      project,
      {
        name: "Card",
        effects: [
          { type: "drop-shadow", x: 0, y: 2, blur: 4, spread: 0, color: { var: color.id } },
        ],
      },
      "user",
    );
    expect(tokens(project).effectStyles[style.id]?.effects).toHaveLength(1);
    updateEffectStyle(project, style.id, { effects: [{ type: "layer-blur", radius: 3 }] }, "user");
    expect(tokens(project).effectStyles[style.id]?.effects).toEqual([
      { type: "layer-blur", radius: 3 },
    ]);
    expect(code(() => createEffectStyle(project, { name: "card", effects: [] }, "user"))).toBe(
      "conflict",
    );
    deleteEffectStyle(project, style.id, "user");
    expect(tokens(project).effectStyles).toEqual({});
  });

  it("detaches a bound effect color when its variable is force deleted", () => {
    const { project, collectionId, modeId } = setup();
    const color = createVariable(
      project,
      collectionId,
      { name: "shadow", type: "color", values: { [modeId]: "#abcdef" } },
      "user",
    );
    const style = createEffectStyle(
      project,
      {
        name: "Card",
        effects: [
          { type: "drop-shadow", x: 0, y: 2, blur: 4, spread: 0, color: { var: color.id } },
        ],
      },
      "user",
    );
    deleteVariable(project, collectionId, color.id, "user", { force: true });
    expect(tokens(project).effectStyles[style.id]?.effects[0]).toMatchObject({ color: "#abcdef" });
  });

  it("covers grid style CRUD", () => {
    const { project } = setup();
    const style = createGridStyle(
      project,
      { name: "Desktop", columns: 12, gutter: 24, margin: 32 },
      "user",
    );
    updateGridStyle(project, style.id, { columns: 8, maxWidth: 1200 }, "user");
    expect(tokens(project).gridStyles[style.id]).toMatchObject({
      columns: 8,
      maxWidth: 1200,
      gutter: 24,
    });
    updateGridStyle(project, style.id, { maxWidth: undefined }, "user");
    expect(tokens(project).gridStyles[style.id]).not.toHaveProperty("maxWidth");
    expect(code(() => updateGridStyle(project, style.id, { columns: 0 }, "user"))).toBeDefined();
    deleteGridStyle(project, style.id, "user");
    expect(tokens(project).gridStyles).toEqual({});
  });
});

describe("transactions and concurrency", () => {
  it("runs each operation in one transaction with the given origin", () => {
    const { doc, project, collectionId, modeId } = setup();
    const origins: unknown[] = [];
    doc.on("afterTransaction", (tx: Y.Transaction) => origins.push(tx.origin));
    const dark = addMode(project, collectionId, "Dark", "agent");
    createVariable(
      project,
      collectionId,
      { name: "a", type: "color", values: { [modeId]: "#111", [dark]: "#222" } },
      "agent",
    );
    expect(origins).toEqual(["agent", "agent"]);
  });

  it("merges two peers editing different fields of the same variable", () => {
    const { doc, project, collectionId, modeId } = setup();
    const dark = addMode(project, collectionId, "Dark", "user");
    const v = createVariable(
      project,
      collectionId,
      { name: "color/bg", type: "color", values: { [modeId]: "#fff", [dark]: "#000" } },
      "user",
    );

    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    const peer = projectDoc(other);

    setValue(project, collectionId, v.id, modeId, "#eee", "user");
    setDescription(project, collectionId, v.id, "Background", "user");
    setValue(peer, collectionId, v.id, dark, "#111", "user");
    setScopes(peer, collectionId, v.id, ["fill"], "user");
    setHiddenFromPublishing(peer, collectionId, v.id, true, "user");

    sync(doc, other);

    const expected = {
      id: v.id,
      name: "color/bg",
      type: "color",
      values: { [modeId]: "#eee", [dark]: "#111" },
      description: "Background",
      scopes: ["fill"],
      hiddenFromPublishing: true,
    };
    expect(tokens(project).collections[collectionId]?.variables[v.id]).toEqual(expected);
    expect(tokens(peer).collections[collectionId]?.variables[v.id]).toEqual(expected);
  });

  it("merges concurrent edits of different style fields", () => {
    const { doc, project } = setup();
    const style = createGridStyle(
      project,
      { name: "G", columns: 12, gutter: 24, margin: 32 },
      "user",
    );
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    const peer = projectDoc(other);
    updateGridStyle(project, style.id, { columns: 6 }, "user");
    updateGridStyle(peer, style.id, { gutter: 8 }, "user");
    sync(doc, other);
    expect(tokens(project).gridStyles[style.id]).toMatchObject({
      columns: 6,
      gutter: 8,
      margin: 32,
    });
    expect(tokens(peer).gridStyles[style.id]).toEqual(tokens(project).gridStyles[style.id]);
  });
});

function peerOf(doc: Y.Doc) {
  const other = new Y.Doc();
  Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
  return { doc: other, project: projectDoc(other) };
}

/**
 * Runs `a` and `b` on two peers forked from `doc`, then merges their updates into two fresh
 * documents in both orders.
 */
function mergeBothOrders(
  doc: Y.Doc,
  a: (project: ProjectDocAccessor) => void,
  b: (project: ProjectDocAccessor) => void,
): ProjectDocAccessor[] {
  const base = Y.encodeStateAsUpdate(doc);
  const left = peerOf(doc);
  const right = peerOf(doc);
  a(left.project);
  b(right.project);
  const fromA = Y.encodeStateAsUpdate(left.doc, Y.encodeStateVector(doc));
  const fromB = Y.encodeStateAsUpdate(right.doc, Y.encodeStateVector(doc));
  return [
    [fromA, fromB],
    [fromB, fromA],
  ].map(([first, second]) => {
    const merged = new Y.Doc();
    Y.applyUpdate(merged, base);
    Y.applyUpdate(merged, first!);
    Y.applyUpdate(merged, second!);
    return projectDoc(merged);
  });
}

describe("effects as shared entries", () => {
  const shadow = (y: number, color: string | { var: VarId }) => ({
    type: "drop-shadow" as const,
    x: 0,
    y,
    blur: 4,
    spread: 0,
    color,
  });

  it("detaches every shadow bound to a force deleted variable", () => {
    const { project, collectionId, modeId } = setup();
    const color = createVariable(
      project,
      collectionId,
      { name: "shadow", type: "color", values: { [modeId]: "#abcdef" } },
      "user",
    );
    const style = createEffectStyle(
      project,
      { name: "Card", effects: [shadow(1, { var: color.id }), shadow(2, { var: color.id })] },
      "user",
    );
    deleteVariable(project, collectionId, color.id, "user", { force: true });
    expect(tokens(project).effectStyles[style.id]?.effects).toEqual([
      shadow(1, "#abcdef"),
      shadow(2, "#abcdef"),
    ]);
    expect(generateStylesCss(tokens(project)).issues).toEqual([]);
  });

  it("merges concurrent edits of two shadows of one style", () => {
    const { doc, project } = setup();
    const style = createEffectStyle(
      project,
      { name: "Card", effects: [shadow(1, "#000"), shadow(2, "#111")] },
      "user",
    );
    const merged = mergeBothOrders(
      doc,
      (peer) =>
        updateEffectStyle(
          peer,
          style.id,
          { effects: [{ ...shadow(1, "#000"), x: 5 }, shadow(2, "#111")] },
          "user",
        ),
      (peer) =>
        updateEffectStyle(
          peer,
          style.id,
          { effects: [shadow(1, "#000"), { ...shadow(2, "#111"), blur: 9 }] },
          "user",
        ),
    );
    for (const result of merged) {
      expect(tokens(result).effectStyles[style.id]?.effects).toEqual([
        { ...shadow(1, "#000"), x: 5 },
        { ...shadow(2, "#111"), blur: 9 },
      ]);
    }
  });

  it("replaces an effect of another kind and trims removed effects", () => {
    const { project } = setup();
    const style = createEffectStyle(
      project,
      { name: "Card", effects: [shadow(1, "#000"), shadow(2, "#111")] },
      "user",
    );
    updateEffectStyle(project, style.id, { effects: [{ type: "layer-blur", radius: 3 }] }, "user");
    expect(tokens(project).effectStyles[style.id]?.effects).toEqual([
      { type: "layer-blur", radius: 3 },
    ]);
  });
});

describe("modes as shared entries", () => {
  function twoModes() {
    const context = setup();
    const dark = addMode(context.project, context.collectionId, "Dark", "user");
    return { ...context, dark };
  }

  it("keeps one entry when two peers rename the same mode", () => {
    const { doc, collectionId, modeId, dark } = twoModes();
    const merged = mergeBothOrders(
      doc,
      (peer) => renameMode(peer, collectionId, dark, "Night", "user"),
      (peer) => renameMode(peer, collectionId, dark, "Midnight", "user"),
    );
    const [first, second] = merged.map((p) => tokens(p).collections[collectionId]?.modes);
    expect(first).toEqual(second);
    expect(first?.map((m) => m.id)).toEqual([modeId, dark]);
  });

  it("does not resurrect a mode renamed while another peer deletes it", () => {
    const { doc, collectionId, modeId, dark } = twoModes();
    const merged = mergeBothOrders(
      doc,
      (peer) => deleteMode(peer, collectionId, dark, "user"),
      (peer) => renameMode(peer, collectionId, dark, "Night", "user"),
    );
    for (const result of merged) {
      expect(tokens(result).collections[collectionId]?.modes).toEqual([
        { id: modeId, name: "Mode 1" },
      ]);
    }
  });

  it("enforces unique mode slugs, not only unique display names", () => {
    const { project, collectionId, dark } = twoModes();
    expect(code(() => addMode(project, collectionId, "mode 1", "user"))).toBe("conflict");
    expect(code(() => addMode(project, collectionId, "DARK!", "user"))).toBe("conflict");
    expect(code(() => renameMode(project, collectionId, dark, "Mode-1", "user"))).toBe("conflict");
    renameMode(project, collectionId, dark, "dark", "user");
    expect(tokens(project).collections[collectionId]?.modes[1]?.name).toBe("dark");
  });
});

describe("merged states that local checks cannot prevent", () => {
  function css(project: ProjectDocAccessor) {
    return generateTokenCss(project.tokens.toJSON());
  }

  it("synthesizes a live default mode when two peers delete the remaining modes", () => {
    const { doc, project, collectionId, modeId } = setup();
    const dark = addMode(project, collectionId, "Dark", "user");
    const a = createVariable(project, collectionId, { name: "a", type: "color" }, "user");
    const merged = mergeBothOrders(
      doc,
      (peer) => deleteMode(peer, collectionId, modeId, "user"),
      (peer) => deleteMode(peer, collectionId, dark, "user"),
    );
    const [first, second] = merged.map((p) => readTokenSet(p));
    expect(first).toEqual(second);
    const synthesized = collectionId as string as ModeId;
    expect(first?.tokens.collections[collectionId]).toMatchObject({
      modes: [{ id: synthesized, name: "Mode 1" }],
      defaultModeId: synthesized,
    });
    expect(merged.map(css)[0]).toEqual({
      css: "",
      issues: [{ code: "collection_without_modes", collection: collectionId, mode: synthesized }],
    });

    const [byValue, byMode] = merged as [ProjectDocAccessor, ProjectDocAccessor];
    setValue(byValue, collectionId, a.id, synthesized, "#123456", "user");
    expect(readTokenSet(byValue).issues).toEqual([]);
    expect(projectDocToJSON(byValue.doc).tokens.collections[collectionId]?.defaultModeId).toBe(
      synthesized,
    );
    expect(css(byValue).css).toBe(":root {\n  --a: #123456;\n}\n");

    const light = addMode(byMode, collectionId, "Light", "user");
    expect(readTokenSet(byMode).issues).toEqual([]);
    expect(tokens(byMode).collections[collectionId]?.modes.map((m) => m.id)).toEqual([
      synthesized,
      light,
    ]);
  });

  it("falls back to the first live mode when the default mode was deleted concurrently", () => {
    const { doc, project, collectionId, modeId } = setup();
    const dark = addMode(project, collectionId, "Dark", "user");
    const dim = addMode(project, collectionId, "Dim", "user");
    const v = createVariable(project, collectionId, { name: "a", type: "color" }, "user");
    setValue(project, collectionId, v.id, dim, "#123456", "user");
    const merged = mergeBothOrders(
      doc,
      (peer) => deleteMode(peer, collectionId, modeId, "user"),
      (peer) => deleteMode(peer, collectionId, dark, "user"),
    );
    const [first, second] = merged.map(css);
    expect(first).toEqual(second);
    expect(first?.issues).toEqual([
      { code: "missing_default_mode", collection: collectionId, mode: dim },
    ]);
    expect(first?.css).toBe(":root {\n  --a: #123456;\n}\n");
    expect(readTokenSet(merged[0]!).tokens.collections[collectionId]?.defaultModeId).toBe(dim);
    renameCollection(merged[0]!, collectionId, "Theme 2", "user");
    expect(projectDocToJSON(merged[0]!.doc).tokens.collections[collectionId]?.defaultModeId).toBe(
      dim,
    );
    expect(readTokenSet(merged[0]!).issues).toEqual([]);
  });

  it("breaks an alias cycle created by two peers the same way in both update orders", () => {
    const { doc, project, collectionId, modeId } = setup();
    const x = createVariable(project, collectionId, { name: "x", type: "color" }, "user");
    const y = createVariable(project, collectionId, { name: "y", type: "color" }, "user");
    createVariable(project, collectionId, { name: "ok", type: "color" }, "user");
    const merged = mergeBothOrders(
      doc,
      (peer) => setAlias(peer, collectionId, x.id, modeId, y.id, "user"),
      (peer) => setAlias(peer, collectionId, y.id, modeId, x.id, "user"),
    );
    const [first, second] = merged.map(css);
    expect(first).toEqual(second);
    expect(first?.issues).toEqual([{ code: "alias_cycle", variables: [x.id, y.id].sort() }]);
    const [left, right] = merged.map((p) => readTokenSet(p).tokens);
    expect(left).toEqual(right);
    expect(analyzeAliases(indexVariables(left!)).issues).toEqual([]);
    expect(first?.css).toBe(":root {\n  --ok: #000000;\n}\n");
  });
});

describe("forced deletion", () => {
  function withDependents() {
    const context = setup();
    const { project, collectionId, modeId } = context;
    const target = createVariable(
      project,
      collectionId,
      { name: "size", type: "number", values: { [modeId]: 14 } },
      "user",
    );
    const other = createCollection(project, { name: "Other" }, "user");
    const alias = createVariable(
      project,
      other.collectionId,
      { name: "a", type: "number" },
      "user",
    );
    setAlias(project, other.collectionId, alias.id, other.modeId, target.id, "user");
    createTextStyle(
      project,
      {
        name: "Body",
        fontFamily: "Inter",
        fontWeight: 400,
        fontSize: { var: target.id },
        lineHeight: 1.4,
        letterSpacing: 0,
      },
      "user",
    );
    return { ...context, target, other, alias };
  }

  function countUpdates(doc: Y.Doc, run: () => void): number {
    let updates = 0;
    const count = () => (updates += 1);
    doc.on("update", count);
    run();
    doc.off("update", count);
    return updates;
  }

  it("detaches references and deletes a variable in one transaction", () => {
    const { doc, project, collectionId, target, other, alias } = withDependents();
    const updates = countUpdates(doc, () =>
      deleteVariable(project, collectionId, target.id, "user", { force: true }),
    );
    expect(updates).toBe(1);
    const read = tokens(project);
    expect(read.collections[other.collectionId]?.variables[alias.id]?.values).toEqual({
      [other.modeId]: 14,
    });
    expect(Object.values(read.textStyles)[0]?.fontSize).toBe(14);
  });

  it("detaches references and deletes a collection in one transaction", () => {
    const { doc, project, collectionId } = withDependents();
    const updates = countUpdates(doc, () =>
      deleteCollection(project, collectionId, "user", { force: true }),
    );
    expect(updates).toBe(1);
    expect(tokens(project).collections[collectionId]).toBeUndefined();
  });
});

describe("validated reads", () => {
  it("operates on a token set holding an invalid entry from a peer", () => {
    const { project, collectionId, modeId } = setup();
    const a = createVariable(project, collectionId, { name: "a", type: "color" }, "user");
    const b = createVariable(project, collectionId, { name: "b", type: "color" }, "user");
    const variables = project.tokens.record("collections")?.at(collectionId)?.record("variables");
    variables?.y.set(
      "brokenvar001",
      new Y.Map<unknown>([
        ["id", "brokenvar001"],
        ["name", "broken"],
        ["type", "color"],
      ]),
    );
    setAlias(project, collectionId, a.id, modeId, b.id, "user");
    expect(readTokenSet(project).issues).toEqual([
      { code: "invalid_entry", path: ["collections", collectionId, "variables", "brokenvar001"] },
    ]);
    expect(readTokenSet(project).tokens.collections[collectionId]?.variables[a.id]?.values).toEqual(
      { [modeId]: { alias: b.id } },
    );
  });
});

describe("aliases across exclusive modes", () => {
  it("allows opposite aliases in two modes of one collection", () => {
    const { project, collectionId, modeId } = setup();
    const dark = addMode(project, collectionId, "Dark", "user");
    const a = createVariable(project, collectionId, { name: "a", type: "color" }, "user");
    const b = createVariable(project, collectionId, { name: "b", type: "color" }, "user");
    setAlias(project, collectionId, a.id, modeId, b.id, "user");
    setAlias(project, collectionId, b.id, dark, a.id, "user");
    expect(code(() => setAlias(project, collectionId, b.id, modeId, a.id, "user"))).toBe(
      "alias_cycle",
    );
    expect(generateTokenCss(tokens(project)).issues).toEqual([]);
  });
});

describe("raw entries written by peers", () => {
  it("ignores a null mode entry and keeps every mode operation working", () => {
    const { project, collectionId, modeId } = setup();
    const dark = addMode(project, collectionId, "Dark", "user");
    const v = createVariable(project, collectionId, { name: "a", type: "color" }, "user");
    project.tokens.record("collections")?.at(collectionId)?.objects("modes")?.y.insert(0, [null]);

    renameMode(project, collectionId, dark, "Night", "user");
    setValue(project, collectionId, v.id, dark, "#222222", "user");
    const dim = addMode(project, collectionId, "Dim", "user");
    setDefaultMode(project, collectionId, dark, "user");
    deleteMode(project, collectionId, modeId, "user");
    const { tokens: read, issues } = readTokenSet(project);
    expect(read.collections[collectionId]?.modes).toEqual([
      { id: dark, name: "Night" },
      { id: dim, name: "Dim" },
    ]);
    expect(read.collections[collectionId]?.variables[v.id]?.values).toEqual({
      [dark]: "#222222",
      [dim]: "#000000",
    });
    expect(issues).toEqual([
      { code: "invalid_entry", path: ["collections", collectionId, "modes", "0"] },
    ]);
  });

  it("writes a value when the stored values of a variable are a plain object", () => {
    const { project, collectionId, modeId } = setup();
    const v = createVariable(project, collectionId, { name: "a", type: "color" }, "user");
    project.tokens
      .record("collections")
      ?.at(collectionId)
      ?.record("variables")
      ?.at(v.id)
      ?.y.set("values", { [modeId]: "#111111" });
    setValue(project, collectionId, v.id, modeId, "#222222", "user");
    expect(tokens(project).collections[collectionId]?.variables[v.id]?.values).toEqual({
      [modeId]: "#222222",
    });
  });
});

describe("concurrent effect list edits", () => {
  const shadow = (y: number, color = "#000") => ({
    type: "drop-shadow" as const,
    x: 0,
    y,
    blur: 4,
    spread: 0,
    color,
  });

  it("keeps an edit of the second shadow when another peer removes the first", () => {
    const { doc, project } = setup();
    const style = createEffectStyle(
      project,
      { name: "Card", effects: [shadow(1), shadow(2)] },
      "user",
    );
    const merged = mergeBothOrders(
      doc,
      (peer) => updateEffectStyle(peer, style.id, { effects: [shadow(2)] }, "user"),
      (peer) =>
        updateEffectStyle(
          peer,
          style.id,
          { effects: [shadow(1), { ...shadow(2), blur: 12 }] },
          "user",
        ),
    );
    for (const result of merged) {
      expect(tokens(result).effectStyles[style.id]?.effects).toEqual([{ ...shadow(2), blur: 12 }]);
    }
  });

  it("inserts, removes and reorders effects without touching the ones that stay", () => {
    const { project } = setup();
    const style = createEffectStyle(
      project,
      { name: "Card", effects: [shadow(1), shadow(2), shadow(3)] },
      "user",
    );
    const effects = () =>
      project.tokens.record("effectStyles")?.at(style.id)?.objects("effects")?.y.toArray();
    const [, second, third] = effects() ?? [];
    updateEffectStyle(
      project,
      style.id,
      { effects: [shadow(0), shadow(2), { type: "layer-blur", radius: 2 }, shadow(3)] },
      "user",
    );
    expect(tokens(project).effectStyles[style.id]?.effects).toEqual([
      shadow(0),
      shadow(2),
      { type: "layer-blur", radius: 2 },
      shadow(3),
    ]);
    const after = effects() ?? [];
    expect(after).toHaveLength(4);
    expect(after).toContain(second);
    expect(after).toContain(third);
  });

  it("reorders by rewriting only the order field, keeping a concurrent edit of the moved effect", () => {
    const { doc, project } = setup();
    const a = shadow(1);
    const b = shadow(2);
    const style = createEffectStyle(project, { name: "Card", effects: [a, b] }, "user");
    const merged = mergeBothOrders(
      doc,
      (peer) => updateEffectStyle(peer, style.id, { effects: [b, a] }, "user"),
      (peer) => updateEffectStyle(peer, style.id, { effects: [{ ...a, blur: 20 }, b] }, "user"),
    );
    for (const result of merged) {
      expect(tokens(result).effectStyles[style.id]?.effects).toEqual([b, { ...a, blur: 20 }]);
    }
  });

  it("moves an effect between two others with a fractional order and only writes that field", () => {
    const { project } = setup();
    const style = createEffectStyle(
      project,
      { name: "Card", effects: [shadow(1), shadow(2), shadow(3)] },
      "user",
    );
    const list = project.tokens.record("effectStyles")?.at(style.id)?.objects("effects");
    const changed: string[] = [];
    list?.y.observeDeep((events) => {
      for (const event of events) {
        changed.push(...(event instanceof Y.YMapEvent ? event.keysChanged : ["<list>"]));
      }
    });
    updateEffectStyle(project, style.id, { effects: [shadow(1), shadow(3), shadow(2)] }, "user");
    expect(changed).toEqual(["order"]);
    expect(tokens(project).effectStyles[style.id]?.effects).toEqual([
      shadow(1),
      shadow(3),
      shadow(2),
    ]);
    expect(list?.toArray().map((entry) => (entry as unknown as { order: number }).order)).toEqual([
      0, 1, 0.5,
    ]);
  });

  it("caps the number of effects of a style", () => {
    const { project } = setup();
    const effects = Array.from({ length: 65 }, (_, i) => shadow(i));
    expect(code(() => createEffectStyle(project, { name: "Many", effects }, "user"))).toBe(
      "too_big",
    );
  });
});
