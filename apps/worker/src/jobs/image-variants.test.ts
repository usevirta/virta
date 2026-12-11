import { describe, expect, it } from "vitest";
import { DEFAULT_IMAGE_LIMITS, effectiveImageLimits, imageJobConcurrency } from "./image-variants";

describe("imageJobConcurrency", () => {
  it("fits worst-case jobs in the memory budget, at least one", () => {
    const MiB = 1024 * 1024;
    // 100 MP at 8 bytes per pixel is 800 MB per job.
    expect(imageJobConcurrency(2048 * MiB, DEFAULT_IMAGE_LIMITS)).toBe(2);
    expect(imageJobConcurrency(4096 * MiB, DEFAULT_IMAGE_LIMITS)).toBe(5);
    expect(imageJobConcurrency(256 * MiB, DEFAULT_IMAGE_LIMITS)).toBe(1);
    expect(
      imageJobConcurrency(2048 * MiB, { ...DEFAULT_IMAGE_LIMITS, maxTotalPixels: 10_000_000 }),
    ).toBe(26);
  });
});

describe("effectiveImageLimits", () => {
  const MiB = 1024 * 1024;

  it("keeps the configured limits when one job fits the budget", () => {
    expect(effectiveImageLimits(2048 * MiB, DEFAULT_IMAGE_LIMITS)).toEqual(DEFAULT_IMAGE_LIMITS);
    // A 48 MP still fits the default per-frame limit.
    expect(DEFAULT_IMAGE_LIMITS.maxPixels).toBeGreaterThanOrEqual(8000 * 6000);
  });

  it("lowers the pixel caps so a single job never exceeds a small budget", () => {
    const limits = effectiveImageLimits(256 * MiB, DEFAULT_IMAGE_LIMITS);
    expect(limits).toEqual({ maxPixels: 33_554_432, maxFrames: 300, maxTotalPixels: 33_554_432 });
    expect(limits.maxTotalPixels * 8).toBeLessThanOrEqual(256 * MiB);
    expect(imageJobConcurrency(256 * MiB, limits)).toBe(1);
  });
});
