import { createCollection, createVariable, readTokenSet, setScopes, setValue } from "@virta/tokens";
import { describe, expect, it } from "vitest";
import { tokenFixture } from "../../features/tokens/test-fixture";
import {
  bindValue,
  candidateVariables,
  detachedValue,
  shownValue,
  tokenLabel,
  variableByCssName,
  varReference,
} from "./token-binding";

function tokens() {
  const { project } = tokenFixture();
  const { collectionId, modeId } = createCollection(
    project,
    { name: "Shape", modeName: "Value" },
    "system",
  );
  const radius = createVariable(
    project,
    collectionId,
    { name: "radius/md", type: "number" },
    "system",
  );
  setValue(project, collectionId, radius.id, modeId, 12, "system");
  setScopes(project, collectionId, radius.id, ["radius"], "system");
  const font = createVariable(
    project,
    collectionId,
    { name: "font/body", type: "string" },
    "system",
  );
  setValue(project, collectionId, font.id, modeId, "Inter, sans-serif", "system");
  setScopes(project, collectionId, font.id, ["font-family"], "system");
  const stroke = createVariable(
    project,
    collectionId,
    { name: "stroke", type: "number" },
    "system",
  );
  setValue(project, collectionId, stroke.id, modeId, 2, "system");
  setScopes(project, collectionId, stroke.id, ["stroke"], "system");
  return readTokenSet(project).tokens;
}

const names = (groups: ReturnType<typeof candidateVariables>) =>
  groups.flatMap((group) => group.variables.map((variable) => variable.name));

describe("token binding", () => {
  it("offers the variables of the field's type and scope", () => {
    const set = tokens();
    expect(names(candidateVariables(set, "radius"))).toContain("radius/md");
    expect(names(candidateVariables(set, "gap"))).not.toContain("radius/md");
    const fills = names(candidateVariables(set, "fill"));
    expect(fills).toContain("color/brand/500");
    expect(fills).not.toContain("spacing/sm");
    // A font family is a string; a weight is a number.
    expect(names(candidateVariables(set, "font-family"))).toEqual(["font/heading", "font/body"]);
    expect(names(candidateVariables(set, "font-weight"))).not.toContain("font/body");
    expect(names(candidateVariables(set, "fill", "gray"))).toEqual(
      fills.filter((name) => name.includes("gray")),
    );
  });

  it("reads var() references and names them", () => {
    const set = tokens();
    expect(varReference("var(--color-brand-500)")).toBe("--color-brand-500");
    expect(varReference("var( --x , 4px)")).toBe("--x");
    expect(varReference("calc(var(--x) * 2)")).toBeNull();
    expect(tokenLabel(set, "var(--color-brand-500)")).toBe("color/brand/500");
    expect(tokenLabel(set, "var(--unknown)")).toBe("--unknown");
    expect(tokenLabel(set, "#fff")).toBe("#fff");
  });

  it("detaches a bound value to the variable's literal value", () => {
    const set = tokens();
    // A length field reads pixels; elsewhere a number keeps the unit it has in the CSS.
    expect(detachedValue(set, "var(--radius-md)", true)).toBe("12px");
    expect(detachedValue(set, "var(--radius-md)")).toBe("12px");
    expect(detachedValue(set, "calc(var(--stroke) * 1px)", true)).toBe("2px");
    expect(detachedValue(set, "var(--stroke)")).toBe("2");
    expect(detachedValue(set, "var(--color-brand-500)")).toBe("#8C78FF");
    expect(detachedValue(set, "var(--unknown)")).toBeNull();
    expect(detachedValue(set, "12px", true)).toBeNull();
  });

  it("binds a unitless number to a length field through calc()", () => {
    const set = tokens();
    const variable = (property: string) => variableByCssName(set, property)!;
    // Unitless (`--stroke: 2`): a length needs the conversion; elsewhere it is used as is.
    expect(bindValue(set, variable("--stroke"), { length: true })).toBe(
      "calc(var(--stroke) * 1px)",
    );
    expect(bindValue(set, variable("--stroke"))).toBe("var(--stroke)");
    // In pixels already (radius scope): as is, or wrapped for a value list.
    expect(bindValue(set, variable("--radius-md"), { length: true })).toBe("var(--radius-md)");
    expect(bindValue(set, variable("--radius-md"), { length: true, calc: true })).toBe(
      "calc(var(--radius-md))",
    );
    expect(bindValue(set, variable("--stroke"), { length: true, calc: true })).toBe(
      "calc(var(--stroke) * 1px)",
    );
    // Both forms still read as bound.
    expect(varReference("calc(var(--stroke) * 1px)")).toBe("--stroke");
    expect(varReference("calc( var(--radius-md) )")).toBe("--radius-md");
    expect(varReference("calc(var(--x) * 2px)")).toBeNull();
    expect(tokenLabel(set, "calc(var(--stroke) * 1px)")).toBe("stroke");
  });

  it("shows numbers with their unit", () => {
    const set = tokens();
    const stroke = variableByCssName(set, "--stroke")!;
    const radius = variableByCssName(set, "--radius-md")!;
    expect(shownValue(set, stroke, 2)).toBe("2");
    expect(shownValue(set, stroke, 2, true)).toBe("2px");
    expect(shownValue(set, radius, 12)).toBe("12px");
    expect(shownValue(set, radius, "x")).toBe("x");
  });
});
