import { it, expect } from "vitest";
import { classChanges } from "./class-changes";

it("patches only class edits of unique, addressed elements", () => {
  const before = '<div data-vid="abcdefgh">hello</div>';
  const after = before.replace(">", ' class="p-4 bg-blue-500">');
  expect(classChanges(before, after)).toEqual(new Map([["abcdefgh", "p-4 bg-blue-500"]]));
  expect(classChanges(after, before)).toEqual(new Map([["abcdefgh", null]]));
  expect(classChanges(before, after.replace("hello", "bye"))).toBeNull();
  expect(classChanges(before + before, after + before)).toBeNull();
});
