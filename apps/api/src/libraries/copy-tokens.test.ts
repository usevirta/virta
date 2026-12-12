import { newId, TokenSet } from "@virta/schema";
import { emptyProject } from "@virta/schema/ops/test-utils";
import { cssName, generateTokenCss } from "@virta/tokens";
import { expect, it } from "vitest";
import { copyTokens } from "./copy-tokens";

it.each([true, false])("copies variable values and alias bindings (replace %s)", (replace) => {
  const mode = newId<"ModeId">(),
    collection = newId<"CollectionId">(),
    tone = newId<"VarId">(),
    ink = newId<"VarId">();
  const tokens = TokenSet.parse({
    collections: {
      [collection]: {
        id: collection,
        name: "Theme",
        modes: [{ id: mode, name: "Light" }],
        defaultModeId: mode,
        variables: {
          [tone]: { id: tone, name: "tone", type: "color", values: { [mode]: "#abc" } },
          [ink]: { id: ink, name: "ink", type: "color", values: { [mode]: { alias: tone } } },
        },
      },
    },
    textStyles: {},
    gridStyles: {},
    effectStyles: {},
  });
  const project = emptyProject();
  const result = copyTokens(project, tokens, "acme-copy", replace);
  const local = Object.values(project.tokens.get("collections"))[0]!;
  const localTone = result.ids.get(tone)!;
  const localInk = result.ids.get(ink)!;
  expect(cssName(local.variables[localTone]!)).toBe(replace ? "--tone" : "--acme-copy-tone");
  expect(local.variables[localInk]?.values[mode]).toEqual({ alias: localTone });
  expect(local.variables[localTone]?.values[mode]).toBe("#abc");
  expect(localTone === tone).toBe(replace);
  expect(tokens.collections[collection]?.variables[tone]?.cssName).toBeUndefined();
});

it("keeps a project alias bound when the copied variable needs a different CSS name", () => {
  const project = emptyProject();
  const mode = newId<"ModeId">(),
    library = newId<"CollectionId">(),
    local = newId<"CollectionId">();
  const brand = newId<"VarId">(),
    existing = newId<"VarId">(),
    alias = newId<"VarId">();
  const collection = { name: "Project", modes: [{ id: mode, name: "Light" }], defaultModeId: mode };
  project.tokens.record("collections")!.set(
    local,
    {
      ...collection,
      id: local,
      variables: {
        [existing]: { id: existing, name: "brand", type: "color", values: { [mode]: "#fff" } },
        [alias]: { id: alias, name: "accent", type: "color", values: { [mode]: { alias: brand } } },
      },
    },
    "user",
  );
  copyTokens(
    project,
    {
      collections: {
        [library]: {
          ...collection,
          id: library,
          name: "Library",
          variables: {
            [brand]: { id: brand, name: "brand", type: "color", values: { [mode]: "#123" } },
          },
        },
      },
      textStyles: {},
      gridStyles: {},
      effectStyles: {},
    },
    "acme-copy",
    true,
  );
  const { css } = generateTokenCss(project.tokens.toJSON());
  expect(css).toContain("--accent: var(--acme-copy-brand);");
  expect(css).toContain("--acme-copy-brand: #123;");
  expect(css).toContain("--brand: #fff;");
});
