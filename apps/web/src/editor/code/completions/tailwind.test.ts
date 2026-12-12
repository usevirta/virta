import { expect, it } from "vitest";
import { utilityMatches } from "./tailwind";

it("bounds suggestions before building items, including an empty or unmatched prefix", () => {
  const names = ["flex", ...Array.from({ length: 150 }, (_, i) => "p-" + i).sort()];
  expect(utilityMatches(names, "")).toEqual([]);
  expect(utilityMatches(names, "py")).toEqual([]);
  expect(utilityMatches(names, "p-")).toEqual(names.slice(1, 51));
  expect(utilityMatches(names, "p-149")).toEqual(["p-149"]);
});
