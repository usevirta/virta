import { expect, it } from "vitest";
import { quickStates } from "./quick-states";
it.each([
  ["input", "checkbox", ["checked", "hover", "focus"]],
  ["details", "", ["open", "hover", "focus"]],
  ["input", "text", ["value", "hover", "focus"]],
  ["div", "", ["hover", "focus"]],
] as const)("offers applicable states for %s %s", (tag, type, expected) => {
  expect(quickStates(tag, type, false, false)).toEqual(expected);
});
