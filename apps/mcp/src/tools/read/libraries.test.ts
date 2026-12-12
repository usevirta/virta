import { describe, expect, it } from "vitest";
import { ByteLru } from "./libraries";

describe("byte-bounded cache", () => {
  const cache = () => new ByteLru<string>(10, (value) => value.length);

  it("evicts the least recently read entries to stay within its budget", () => {
    const lru = cache();
    lru.set("a", "aaaa");
    lru.set("b", "bbbb");
    expect(lru.get("a")).toBe("aaaa");
    lru.set("c", "cccc");
    expect(lru.has("b")).toBe(false);
    expect(lru.has("a")).toBe(true);
    expect(lru.has("c")).toBe(true);
    expect(lru.bytes).toBe(8);
  });

  it("never keeps a value over the whole budget, and replaces a key's weight", () => {
    const lru = cache();
    lru.set("big", "x".repeat(11));
    expect(lru.has("big")).toBe(false);
    lru.set("a", "aaaa");
    lru.set("a", "aa");
    expect(lru.bytes).toBe(2);
    lru.clear();
    expect(lru.bytes).toBe(0);
  });
});
