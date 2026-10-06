import { describe, expect, it } from "vitest";
import { createMemoryStorage } from "./storage-shim";

describe("createMemoryStorage", () => {
  it("implements getItem, setItem, removeItem, clear, key and length", () => {
    const storage = createMemoryStorage();
    expect(storage.length).toBe(0);
    expect(storage.getItem("a")).toBeNull();

    storage.setItem("a", "1");
    storage.setItem("b", "2");
    expect(storage.getItem("a")).toBe("1");
    expect(storage.length).toBe(2);
    expect(storage.key(0)).toBe("a");
    expect(storage.key(1)).toBe("b");
    expect(storage.key(2)).toBeNull();

    storage.setItem("a", "3");
    expect(storage.getItem("a")).toBe("3");
    expect(storage.key(0)).toBe("a");

    storage.removeItem("a");
    expect(storage.getItem("a")).toBeNull();
    expect(storage.length).toBe(1);
    expect(storage.key(0)).toBe("b");
    storage.removeItem("missing");

    storage.clear();
    expect(storage.length).toBe(0);
    expect(storage.key(0)).toBeNull();
  });

  it("coerces keys, values and indexes like the native Storage", () => {
    const storage = createMemoryStorage();
    storage.setItem(1 as unknown as string, { toString: () => "obj" } as unknown as string);
    storage.setItem("n", null as unknown as string);
    expect(storage.getItem("1")).toBe("obj");
    expect(storage.getItem(1 as unknown as string)).toBe("obj");
    expect(storage.getItem("n")).toBe("null");
    expect(storage.key("1" as unknown as number)).toBe("n");
    expect(storage.key(0.9)).toBe("1");
    expect(storage.key(-1)).toBeNull();
  });

  it("requires arguments", () => {
    const storage = createMemoryStorage() as unknown as Record<
      string,
      (...args: unknown[]) => void
    >;
    expect(() => storage.getItem!()).toThrow(TypeError);
    expect(() => storage.setItem!("a")).toThrow(TypeError);
    expect(() => storage.removeItem!()).toThrow(TypeError);
    expect(() => storage.key!()).toThrow(TypeError);
  });

  it("exposes items as named properties", () => {
    const storage = createMemoryStorage() as Storage & Record<string, unknown>;
    storage.color = 42;
    expect(storage.getItem("color")).toBe("42");
    expect(storage.color).toBe("42");
    expect("color" in storage).toBe(true);
    expect(Object.keys(storage)).toEqual(["color"]);
    expect({ ...storage }).toEqual({ color: "42" });
    expect(delete storage.color).toBe(true);
    expect(storage.getItem("color")).toBeNull();
    expect(storage.color).toBeUndefined();
  });

  it("never lets an item shadow the Storage methods", () => {
    const storage = createMemoryStorage() as Storage & Record<string, unknown>;
    storage.setItem("getItem", "x");
    (storage as Record<string, unknown>).length = 7;
    expect(storage.getItem("getItem")).toBe("x");
    expect(storage.getItem("length")).toBe("7");
    expect(storage.length).toBe(2);
    expect(Object.keys(storage)).toEqual([]);
  });

  it("keeps instances independent", () => {
    const a = createMemoryStorage();
    const b = createMemoryStorage();
    a.setItem("k", "v");
    expect(b.getItem("k")).toBeNull();
  });

  it("inherits from the given Storage prototype", () => {
    class FakeStorage {}
    expect(createMemoryStorage(FakeStorage.prototype)).toBeInstanceOf(FakeStorage);
  });
});
