import { Flow, NodeId } from "@virta/schema";
import { expect, it } from "vitest";
import { begin, externalUrl, navigate } from "./navigator";

const start = NodeId.parse("frame0000001");
const flow = Flow.parse({
  id: "flow00000001",
  from: { frameId: start, vid: "button01" },
  to: { frameId: "frame0000002" },
  trigger: "click",
  presentation: "navigate",
  animation: "instant",
  durationMs: 0,
  easing: "linear",
});
const initial = begin(start);

it("replaces the device, returns through history and remounts on restart", () => {
  const next = navigate(initial, flow);
  expect(next.layers.map((l) => l.id)).toEqual(["frame0000002"]);
  expect(navigate(next, "back").layers).toEqual(initial.layers);
  expect(navigate(next, "restart")).toEqual(begin(start, 2));
  expect(navigate(initial, "close-overlay")).toBe(initial);
});
it("stacks, swaps and closes only the top overlay", () => {
  const first = navigate(initial, { ...flow, presentation: "overlay" });
  const second = navigate(first, { ...flow, presentation: "overlay", overlayPosition: "bottom" });
  const swap = navigate(second, {
    ...flow,
    presentation: "swap",
    overlayPosition: "right",
    closeOnOutsideClick: false,
  });
  expect(swap.layers).toHaveLength(3);
  expect(swap.layers.at(-1)).toMatchObject({ position: "right", dismiss: false });
  expect(navigate(swap, "close-overlay").layers).toEqual(first.layers);
  expect(navigate(first, "back").layers).toEqual(initial.layers);
});
it("restores temporary screens only for the corresponding release", () => {
  const next = navigate(initial, { ...flow, trigger: "press" });
  expect(navigate(next, { end: "other" })).toBe(next);
  expect(navigate(next, { end: flow.id }).layers).toEqual(initial.layers);
});
it("only opens absolute web URLs", () => {
  expect(externalUrl("https://example.org")).toBe("https://example.org/");
  expect(externalUrl("javascript:void(0)")).toBeNull();
  expect(externalUrl("/local")).toBeNull();
});
