import { describe, expect, it } from "vitest";
import { AssetCache } from "./cache";

const body = (size: number) => ({ body: Buffer.alloc(size) });

describe("asset cache", () => {
  it("counts hits and misses", () => {
    const cache = new AssetCache(100);
    expect(cache.get("a")).toBeUndefined();
    cache.set("a", body(10));
    expect(cache.get("a")?.body.length).toBe(10);
    expect(cache.stats()).toEqual({ hits: 1, misses: 1, entries: 1, bytes: 10, maxBytes: 100 });
  });

  it("evicts least recently used entries when over the byte budget", () => {
    const cache = new AssetCache(100);
    cache.set("a", body(40));
    cache.set("b", body(40));
    cache.get("a");
    cache.set("c", body(40));
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBeDefined();
    expect(cache.get("c")).toBeDefined();
    expect(cache.stats().bytes).toBe(80);
  });

  it("replaces an entry without double counting its size", () => {
    const cache = new AssetCache(100);
    cache.set("a", body(40));
    cache.set("a", body(30));
    expect(cache.stats()).toMatchObject({ entries: 1, bytes: 30 });
  });

  it("skips entries above the per-entry limit and stores nothing when disabled", () => {
    const limited = new AssetCache(100, 20);
    limited.set("big", body(21));
    expect(limited.accepts(21)).toBe(false);
    expect(limited.stats().entries).toBe(0);
    const disabled = new AssetCache(0);
    disabled.set("a", body(0));
    expect(disabled.stats().entries).toBe(0);
  });
});
