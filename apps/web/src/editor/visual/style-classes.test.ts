import { describe, expect, it } from "vitest";
import { currentStyleClass, styleClasses, withStyleClass } from "./style-classes";

const STYLES = {
  b: { id: "b", name: "Heading / Large" },
  a: { id: "a", name: "Body" },
  c: { id: "c", name: "!!!" },
};

describe("style classes", () => {
  it("names the classes like the generated styles sheet, sorted", () => {
    expect(styleClasses(STYLES, "ts-").map((entry) => entry.className)).toEqual([
      "ts-body",
      "ts-c",
      "ts-heading-large",
    ]);
  });

  it("swaps the element's style class, stale ones included, keeping its other classes", () => {
    expect(currentStyleClass("card ts-body virta-x", "ts-")).toBe("ts-body");
    expect(currentStyleClass("card ts-deleted", "ts-")).toBe("ts-deleted");
    expect(currentStyleClass("card fx-card", "ts-")).toBe("");
    expect(withStyleClass("card ts-body virta-x", "ts-", "ts-heading-large")).toBe(
      "card virta-x ts-heading-large",
    );
    expect(withStyleClass("card ts-body", "ts-", "")).toBe("card");
    // A class of a deleted style goes too; the other kind stays.
    expect(withStyleClass("ts-deleted fx-card", "ts-", "ts-body")).toBe("fx-card ts-body");
  });
});
