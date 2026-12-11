import { describe, expect, it } from "vitest";
import {
  alignDecls,
  displayDecls,
  fieldToLength,
  fieldToTracks,
  gapDecls,
  keepImportant,
  lengthToField,
  plainDeclarations,
  readLayout,
  rowGapDecls,
  shorthandOf,
  spaceBetweenDecls,
  tracksToField,
  wrapDecls,
} from "./layout-mapping";

describe("readLayout", () => {
  it("reads a block element", () => {
    expect(readLayout({ display: "block", "row-gap": "normal", "column-gap": "normal" })).toEqual({
      display: "block",
      direction: "row",
      wrap: false,
      spaceBetween: false,
      align: { x: 0, y: 0 },
      gap: "0",
      rowGap: "0",
      columns: "",
      rows: "",
    });
    expect(readLayout({ display: "inline" }).display).toBe("block");
    expect(readLayout({ display: "none" }).display).toBe("none");
  });

  it("reads auto layout: direction, wrap, gap and the matrix cell per direction", () => {
    const row = readLayout({
      display: "inline-flex",
      "flex-direction": "row-reverse",
      "flex-wrap": "wrap",
      "justify-content": "flex-end",
      "align-items": "center",
      gap: "16px",
      "row-gap": "8px",
    });
    expect(row).toMatchObject({
      display: "flex",
      direction: "row",
      wrap: true,
      align: { x: 2, y: 1 },
      gap: "16",
      rowGap: "8",
    });
    const column = readLayout({
      display: "flex",
      "flex-direction": "column",
      "justify-content": "flex-end",
      "align-items": "center",
    });
    expect(column).toMatchObject({ direction: "column", align: { x: 1, y: 2 } });
  });

  it("reads space-between with the cross axis only", () => {
    const state = readLayout({
      display: "flex",
      "justify-content": "space-between",
      "align-items": "end",
    });
    expect(state).toMatchObject({ spaceBetween: true, align: { x: 1, y: 2 } });
  });

  it("reads a two-value gap as row and column gaps", () => {
    expect(readLayout({ display: "flex", gap: "8px 16px" })).toMatchObject({
      gap: "16",
      rowGap: "8",
    });
    expect(readLayout({ display: "flex", gap: "12px" })).toMatchObject({ gap: "12", rowGap: "12" });
    expect(
      readLayout({ display: "grid", gap: "var(--space-2) 24px", "row-gap": "4px" }),
    ).toMatchObject({ gap: "24", rowGap: "4" });
  });

  it("reads grid tracks as counts when they are equal", () => {
    const state = readLayout({
      display: "grid",
      "grid-template-columns": "120px 120px 120px",
      "grid-template-rows": "repeat(2, minmax(0, 1fr))",
    });
    expect(state).toMatchObject({ display: "grid", columns: "3", rows: "2" });
    expect(tracksToField("200px 1fr")).toBe("200px 1fr");
    expect(tracksToField("none")).toBe("");
  });
});

describe("layout declarations", () => {
  it("turns on horizontal auto layout, or keeps a declared direction", () => {
    expect(displayDecls("flex")).toEqual({ display: "flex", "flex-direction": "row" });
    expect(displayDecls("flex", "column")).toEqual({ display: "flex", "flex-direction": "column" });
    expect(displayDecls("grid")).toEqual({ display: "grid" });
  });

  it("writes gaps in pixels for bare numbers, as typed otherwise", () => {
    expect(gapDecls("16")).toEqual({ gap: "16px", "row-gap": null, "column-gap": null });
    expect(gapDecls("var(--space-4)").gap).toBe("var(--space-4)");
    expect(gapDecls("").gap).toBeNull();
    expect(rowGapDecls("8")).toEqual({ "row-gap": "8px" });
    expect(fieldToLength(" 1.5 ")).toBe("1.5px");
    expect(lengthToField("12.5px")).toBe("12.5");
    expect(lengthToField("2rem")).toBe("2rem");
  });

  it("maps matrix cells to justify and align by direction", () => {
    const row = readLayout({ display: "flex" });
    expect(alignDecls({ x: 2, y: 1 }, row)).toEqual({
      "justify-content": "flex-end",
      "align-items": "center",
    });
    const column = readLayout({ display: "flex", "flex-direction": "column" });
    expect(alignDecls({ x: 2, y: 1 }, column)).toEqual({
      "justify-content": "center",
      "align-items": "flex-end",
    });
    const between = readLayout({ display: "flex", "justify-content": "space-between" });
    expect(alignDecls({ x: 0, y: 2 }, between)).toEqual({ "align-items": "flex-end" });
  });

  it("round-trips: the written declarations read back as the chosen state", () => {
    let values: Record<string, string> = { display: "block" };
    const write = (decls: Record<string, string | null>) => {
      const next = { ...values };
      for (const [key, value] of Object.entries(decls)) {
        if (value === null) delete next[key];
        else next[key] = value;
      }
      values = next;
    };
    write(displayDecls("flex"));
    write(gapDecls("24"));
    write(wrapDecls(true));
    write(alignDecls({ x: 1, y: 2 }, readLayout(values)));
    expect(readLayout(values)).toMatchObject({
      display: "flex",
      direction: "row",
      wrap: true,
      gap: "24",
      align: { x: 1, y: 2 },
    });
    write(spaceBetweenDecls(true));
    expect(readLayout(values)).toMatchObject({ spaceBetween: true, align: { x: 1, y: 2 } });
    // Leaving space-between packs to the start, not to the center the matrix showed.
    write(spaceBetweenDecls(false));
    expect(values["justify-content"]).toBe("flex-start");
    expect(readLayout(values)).toMatchObject({ spaceBetween: false, align: { x: 0, y: 2 } });
    expect(fieldToTracks("3")).toBe("repeat(3, minmax(0, 1fr))");
    expect(tracksToField(fieldToTracks("3") ?? "")).toBe("3");
  });

  it("keeps !important on the values an edit replaces", () => {
    const declared = { padding: "8px !important", width: "120px !important", color: "red" };
    expect(plainDeclarations(declared)).toEqual({ padding: "8px", width: "120px", color: "red" });
    expect(
      keepImportant(
        { width: "200px", "padding-left": "24px", "margin-top": "4px", color: null },
        declared,
      ),
    ).toEqual({
      width: "200px !important",
      "padding-left": "24px !important",
      "margin-top": "4px",
      color: null,
    });
    expect(shorthandOf("border-top-left-radius")).toBe("border-radius");
    expect(shorthandOf("border-left-color")).toBe("border-color");
    expect(shorthandOf("gap")).toBeNull();
  });
});
