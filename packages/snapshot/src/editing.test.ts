import { Vid } from "@virta/schema";
import { expect, it } from "vitest";
import { quickAction, recordedTake, recordedActions } from "./editing";
const target = { vid: Vid.parse("abcd1234"), fallback: { css: "#cart" } };

it("accepts a recorder take with timeline edits and rejects invalid or oversized streams", () => {
  const click = { t: "click", target };
  const edited = [
    click,
    { t: "wait", ms: 500 },
    { t: "forceState", states: ["hover"], target: { vid: target.vid } },
  ];
  expect(recordedActions([], recordedTake.parse(edited))).toEqual(edited);
  for (const script of [
    [],
    [{ t: "eval", code: "" }],
    Array(1001).fill(click),
    Array(10).fill({ t: "type", text: "界".repeat(10000), target, replace: true }),
  ]) {
    expect(recordedTake.safeParse(script).success).toBe(false);
  }
});
it("expands quick states exactly as the frame menu does", () => {
  expect(quickAction("checked", target, "input", false, "")).toEqual({
    t: "check",
    target,
    checked: true,
  });
  expect(quickAction("value", target, "input", false, "a")).toEqual({
    t: "setValue",
    target,
    value: "a",
  });
  expect(quickAction("focus", target, "button", false, "")).toEqual({
    t: "forceState",
    target,
    states: ["focus"],
  });
  expect(quickAction("open", target, "details", false, "")).toEqual({
    t: "click",
    target: { fallback: { css: "#cart > summary:first-of-type" } },
  });
  expect(quickAction("open", target, "details", true, "")).toEqual({
    t: "setAttr",
    target,
    name: "open",
    value: "",
  });
});
