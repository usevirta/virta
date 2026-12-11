import { describe, expect, it } from "vitest";
import {
  attributeString,
  MAX_PREVIEW_CELLS,
  previewCells,
  previewHtml,
  variantCombos,
} from "./playground";
import type { PropDef, VariantAxis } from "@virta/schema";

const AXES: VariantAxis[] = [
  { name: "variant", values: ["primary", "secondary"] },
  { name: "size", values: ["sm", "md", "lg"] },
];

describe("component playground", () => {
  it("combines every value of the open axes and the chosen value of the others", () => {
    expect(variantCombos(AXES, {})).toHaveLength(6);
    expect(variantCombos(AXES, { size: "lg" })).toEqual([
      { variant: "primary", size: "lg" },
      { variant: "secondary", size: "lg" },
    ]);
    // A value the axis no longer has shows the whole axis again.
    expect(variantCombos(AXES, { size: "xl" })).toHaveLength(6);
    expect(variantCombos([], {})).toEqual([{}]);
    const wide = [{ name: "a", values: Array.from({ length: 10 }, (_, i) => `v${i}`) }];
    expect(variantCombos([...wide, { name: "b", values: ["x", "y", "z"] }], {})).toHaveLength(
      MAX_PREVIEW_CELLS,
    );
  });

  it("puts the playground props on every host, booleans as bare attributes", () => {
    const props: PropDef[] = [
      { name: "label", type: "string", default: "Place order" },
      { name: "block", type: "boolean", default: false },
      { name: "count", type: "number" },
    ];
    const cells = previewCells(
      { props, variants: [AXES[0]!] },
      { axes: {}, props: { block: true } },
      "default",
    );
    expect(cells.map((cell) => cell.caption)).toEqual(["variant=primary", "variant=secondary"]);
    expect(cells[0]!.attributes).toEqual([
      ["variant", "primary"],
      ["label", "Place order"],
      ["block", ""],
    ]);
    expect(previewCells({ props: [], variants: [] }, { axes: {}, props: {} }, "default")).toEqual([
      { attributes: [], caption: "default" },
    ]);
  });

  it("writes escaped markup", () => {
    expect(
      attributeString([
        ["label", 'a "b" <c>'],
        ["block", ""],
      ]),
    ).toBe(' label="a &quot;b&quot; &lt;c>" block');
    expect(previewHtml("v-button", [{ attributes: [["size", "sm"]], caption: "<x>" }])).toBe(
      '<div class="pv-grid"><div class="pv-cell"><v-button size="sm"></v-button>' +
        '<span class="pv-cap">&lt;x&gt;</span></div></div>',
    );
  });
});
