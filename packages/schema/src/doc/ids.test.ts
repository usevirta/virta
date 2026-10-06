import { describe, expect, it } from "vitest";
import { ID_ALPHABET, NodeId, Vid, newId, newVid } from "./ids";

const alphabet = new RegExp(`^[${ID_ALPHABET}]+$`);

describe("id generators", () => {
  it("newId returns 12 chars from the alphabet", () => {
    for (let i = 0; i < 1000; i++) {
      const id = newId();
      expect(id).toHaveLength(12);
      expect(id).toMatch(alphabet);
    }
  });

  it("newVid returns 8 chars from the alphabet", () => {
    for (let i = 0; i < 1000; i++) {
      const vid = newVid();
      expect(vid).toHaveLength(8);
      expect(vid).toMatch(alphabet);
    }
  });

  it("does not collide over 100k ids", () => {
    const ids = new Set<string>();
    for (let i = 0; i < 100_000; i++) ids.add(newId());
    expect(ids.size).toBe(100_000);
  });

  it("generated ids pass their schemas", () => {
    expect(NodeId.safeParse(newId()).success).toBe(true);
    expect(Vid.safeParse(newVid()).success).toBe(true);
  });

  it("rejects malformed ids", () => {
    expect(NodeId.safeParse("short").success).toBe(false);
    expect(NodeId.safeParse("has space!!!").success).toBe(false);
    expect(Vid.safeParse("A8f2k1m4").success).toBe(false);
    expect(Vid.safeParse("a8f2k1m").success).toBe(false);
  });
});
