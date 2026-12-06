import { ConflictError, ValidationError } from "@virta/schema";
import { readTokenSet } from "@virta/tokens";
import { describe, expect, it } from "vitest";
import { tokenFixture } from "./test-fixture";
import {
  buildRows,
  describeFailure,
  freshVariableName,
  groupOf,
  rowOffsets,
  visibleRange,
} from "./token-model";

function collections() {
  const fixture = tokenFixture();
  const all = readTokenSet(fixture.project).tokens.collections;
  return { fixture, primitives: all[fixture.primitives]! };
}

describe("token model", () => {
  it("splits a hierarchical name into group and leaf", () => {
    expect(groupOf("color/brand/primary")).toBe("color/brand");
    expect(groupOf("solo")).toBe("");
  });

  it("groups rows by path in natural order and counts each group", () => {
    const { primitives } = collections();
    const rows = buildRows(primitives, "", new Set());
    const groups = rows.filter((row) => row.kind === "group").map((row) => row.path);
    expect(groups).toEqual(["color/brand", "color/gray", "font", "spacing"]);
    expect(rows[0]).toMatchObject({ kind: "group", path: "color/brand", count: 2 });
  });

  it("hides the rows of a collapsed group but not while searching", () => {
    const { primitives } = collections();
    const collapsed = new Set(["color/brand"]);
    expect(buildRows(primitives, "", collapsed).filter((r) => r.kind === "variable")).toHaveLength(
      5,
    );
    expect(
      buildRows(primitives, "brand", collapsed).filter((r) => r.kind === "variable"),
    ).toHaveLength(2);
  });

  it("proposes a free name for a new variable", () => {
    const { primitives } = collections();
    expect(freshVariableName(primitives, "spacing")).toBe("spacing/new-variable");
  });

  it("finds the visible window with overscan", () => {
    const { primitives } = collections();
    const rows = buildRows(primitives, "", new Set());
    const offsets = rowOffsets(rows);
    expect(visibleRange(offsets, 0, 100, 0).start).toBe(0);
    const all = visibleRange(offsets, 0, 100000);
    expect(all).toEqual({ start: 0, end: rows.length });
  });

  it("maps domain errors to catalog keys", () => {
    expect(
      describeFailure(new ValidationError([{ path: [], code: "alias_cycle", message: "" }])),
    ).toEqual({ kind: "message", key: "aliasCycle" });
    expect(describeFailure(new ConflictError("x", { name: "a" }))).toEqual({
      kind: "message",
      key: "nameTaken",
    });
    const dependents = { variables: [], styles: [] };
    expect(describeFailure(new ConflictError("x", { dependents }))).toEqual({
      kind: "dependents",
      dependents,
    });
    expect(describeFailure(new Error("x"))).toEqual({ kind: "message", key: "unknown" });
  });
});
