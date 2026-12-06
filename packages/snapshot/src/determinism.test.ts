import { describe, expect, it } from "vitest";
import { createRandom, seedFrom } from "./determinism";

describe("createRandom", () => {
  it("gives the same sequence for the same seed", () => {
    const a = createRandom(42);
    const b = createRandom(42);
    const first = Array.from({ length: 5 }, a);
    expect(Array.from({ length: 5 }, b)).toEqual(first);
    expect(Array.from({ length: 5 }, createRandom(43))).not.toEqual(first);
  });

  it("stays in [0, 1)", () => {
    const random = createRandom(7);
    for (let i = 0; i < 1000; i++) {
      const value = random();
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });
});

describe("seedFrom", () => {
  it("hashes strings stably and keeps numbers as 32-bit seeds", () => {
    expect(seedFrom("")).toBe(0x811c9dc5);
    expect(seedFrom("snapshot-1")).toBe(seedFrom("snapshot-1"));
    expect(seedFrom("snapshot-1")).not.toBe(seedFrom("snapshot-2"));
    expect(seedFrom(2 ** 32 + 5)).toBe(5);
  });
});
