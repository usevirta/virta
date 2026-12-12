import type { Point } from "../coords";

// Iterative Ramer-Douglas-Peucker. Clamp projections to the segment so a reversal survives.
export function simplify(points: readonly Point[], tolerance: number): Point[] {
  if (points.length < 3) return [...points];
  const keep = new Set([0, points.length - 1]);
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop()!;
    const a = points[first]!,
      b = points[last]!;
    const dx = b.x - a.x,
      dy = b.y - a.y;
    let max = tolerance ** 2,
      pivot = -1;
    for (let i = first + 1; i < last; i++) {
      const p = points[i]!,
        x = p.x - a.x,
        y = p.y - a.y;
      const t = Math.max(0, Math.min(1, (x * dx + y * dy) / (dx * dx + dy * dy || 1)));
      const distance = (x - t * dx) ** 2 + (y - t * dy) ** 2;
      if (distance > max) {
        max = distance;
        pivot = i;
      }
    }
    if (pivot >= 0) {
      keep.add(pivot);
      stack.push([first, pivot], [pivot, last]);
    }
  }
  return points.filter((_, i) => keep.has(i));
}

export function strokeGeometry(samples: Point[], zoom: number) {
  const line = simplify(samples, 1 / zoom);
  const xs = line.map((p) => p.x),
    ys = line.map((p) => p.y);
  const x = Math.min(...xs),
    y = Math.min(...ys);
  return {
    x,
    y,
    w: Math.max(1, Math.max(...xs) - x),
    h: Math.max(1, Math.max(...ys) - y),
    points: line.flatMap((p) => [p.x - x, p.y - y]),
    width: Math.max(3, 4 / zoom),
  };
}

export function smoothPath(points: readonly number[]) {
  if (points.length < 4 || points.length % 2) return "";
  let d = `M${points[0]} ${points[1]}`;
  for (let i = 2; i < points.length - 2; i += 2) {
    const x = points[i]!,
      y = points[i + 1]!;
    d += `Q${x} ${y} ${(x + points[i + 2]!) / 2} ${(y + points[i + 3]!) / 2}`;
  }
  return d + `L${points.at(-2)} ${points.at(-1)}`;
}
