import { describe, expect, it } from "vitest";
import { describeValue } from "./errors";

describe("describeValue", () => {
  it("describes errors by name and message", () => {
    expect(describeValue(new TypeError("bad"))).toBe("TypeError: bad");
  });

  it("describes non-Error throws", () => {
    expect(describeValue("plain")).toBe("plain");
    expect(describeValue(42)).toBe("42");
    expect(describeValue(undefined)).toBe("undefined");
    expect(describeValue(Symbol("s"))).toBe("Symbol(s)");
    expect(describeValue({ code: 1, big: 2n })).toBe('{"code":1,"big":"2n"}');
  });

  it("survives cyclic objects", () => {
    const cyclic: Record<string, unknown> = { name: "loop" };
    cyclic.self = cyclic;
    expect(describeValue(cyclic)).toBe('{"name":"loop","self":"[Circular]"}');
  });

  it("never throws", () => {
    const hostile = {
      toJSON() {
        throw new Error("nope");
      },
    };
    expect(describeValue(hostile)).toBe("[object Object]");
    expect(describeValue(Object.create(null))).toBe("{}");
  });
});
