import { it, expect } from "vitest";
import { keyframes } from "./transitions";

it("skips instant motion and crossfades a dissolve", () => {
  expect(keyframes("instant")).toEqual({ incoming: [], outgoing: [] });
  expect(keyframes("dissolve")).toEqual({
    incoming: [{ opacity: 0 }, { opacity: 1 }],
    outgoing: [{ opacity: 1 }, { opacity: 0 }],
  });
});
it.each([
  ["slide-left", 100, 0],
  ["slide-right", -100, 0],
  ["slide-up", 0, 100],
] as const)("slides %s over the stationary screen", (animation, x, y) => {
  expect(keyframes(animation)).toEqual({
    incoming: [{ transform: `translate(${x}%, ${y}%)` }, { transform: "translate(0%, 0%)" }],
    outgoing: [],
  });
});
it("pushes the outgoing frame off the opposite edge", () => {
  const push = keyframes("push");
  expect(push.incoming).toEqual(keyframes("slide-left").incoming);
  expect(push.outgoing.at(-1)).toEqual({ transform: "translate(-100%, 0%)" });
});
