import { expect, it } from "vitest";
import { flip, matchElements } from "./smart-animate";

const first = {
  vid: "button01",
  x: 10,
  y: 15,
  width: 20,
  height: 30,
  opacity: 1,
  css: "",
  text: "",
};
const last = { ...first, x: 20, y: 10, width: 40, height: 10, opacity: 0.2 };
it("inverts the final box around its top left corner", () => {
  expect(flip(first, last)).toBe("translate(-10px, 5px) scale(0.5, 3)");
});
it("matches each vid once and leaves unmatched elements to fade", () => {
  const removed = { ...first, vid: "button02" };
  const added = { ...last, vid: "button03" };
  expect(matchElements([first, removed], [added, last])).toEqual([
    { first: removed },
    { last: added },
    { first, last },
  ]);
  expect(matchElements([first, last], [last, first])).toEqual([
    { first, last },
    { first: last, last: first },
  ]);
});
