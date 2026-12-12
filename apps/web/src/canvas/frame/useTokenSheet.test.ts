import {
  createCollection,
  createTextStyle,
  createVariable,
  readTokenSet,
  setValue,
} from "@virta/tokens";
import { describe, expect, it } from "vitest";
import { tokenFixture } from "../../features/tokens/test-fixture";
import { tokenSheetOf } from "./useTokenSheet";

describe("tokenSheetOf", () => {
  it("puts the variables first and the styles using them after", () => {
    const { project } = tokenFixture();
    const { collectionId, modeId } = createCollection(project, { name: "Brand" }, "user");
    const brand = createVariable(
      project,
      collectionId,
      { name: "color/brand/primary", type: "color" },
      "user",
    );
    setValue(project, collectionId, brand.id, modeId, "#8C78FF", "user");
    createTextStyle(
      project,
      {
        name: "Heading",
        fontFamily: "Georgia, serif",
        fontWeight: 600,
        fontSize: 32,
        lineHeight: 40,
        letterSpacing: 0,
      },
      "user",
    );
    const { css } = tokenSheetOf(readTokenSet(project).tokens);
    expect(css).toContain("--color-brand-primary");
    expect(css).toContain(".ts-heading");
    expect(css.indexOf("--color-brand-primary")).toBeLessThan(css.indexOf(".ts-heading"));
  });

  it("is empty without tokens", () => {
    const empty = { collections: {}, textStyles: {}, effectStyles: {}, gridStyles: {} };
    expect(tokenSheetOf(empty).css).toBe("");
  });
});
