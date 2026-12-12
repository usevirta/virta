import { IconSet } from "@virta/schema";
import { expect, it } from "vitest";
import { iconSuggestions } from "./icons";

it("filters set and icon prefixes only inside the system element's name", () => {
  const id = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const set = IconSet.parse({
    id: "icons0000001",
    name: "ui",
    icons: { home: id, "arrow-right": id },
  });
  expect(iconSuggestions('<virta-icon name="ui/ar', [set])?.names).toEqual(["ui/arrow-right"]);
  expect(iconSuggestions('<div name="ui/ar', [set])).toBeNull();
});
