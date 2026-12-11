import { createCollection, createVariable, readTokenSet, setScopes, setValue } from "@virta/tokens";
import { describe, expect, it } from "vitest";
import { tokenFixture } from "../../features/tokens/test-fixture";
import { candidateVariables, tokenLabel, varReference } from "./token-binding";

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
});
