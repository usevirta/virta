import { expect, it } from "vitest";
import { simplify, strokeGeometry, smoothPath } from "./freehand";

it("reduces a noisy line within tolerance and keeps reversals", () => {
  const points = Array.from({ length: 101 }, (_, x) => ({ x, y: 0.4 * Math.sin(x) }));
  const line = simplify(points, 0.8);
  expect(line).toEqual([points[0], points[100]]);
  for (const { x, y } of points) expect(Math.abs(y - (line[1]!.y * x) / 100)).toBeLessThan(0.8);
  const back = [
    { x: 0, y: 0 },
    { x: 8, y: 0 },
    { x: 1, y: 0 },
  ];
  expect(simplify(back, 1)).toEqual(back);
});
it("stores local points and preserves detail at high zoom", () => {
  const samples = [
    { x: 10, y: 15 },
    { x: 12, y: 15.5 },
    { x: 14, y: 15 },
  ];
  expect(strokeGeometry(samples, 1).points).toEqual([0, 0, 4, 0]);
  expect(smoothPath(strokeGeometry(samples, 4).points)).toBe("M0 0Q2 0.5 3 0.25L4 0");
});
