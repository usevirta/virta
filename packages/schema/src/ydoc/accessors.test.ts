import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import {
  isDocOrigin,
  ListAccessor,
  ObjectAccessor,
  toY,
  transact,
  transactionOrigin,
  yShape,
  type DocOrigin,
} from "./accessors";

type Item = { id: string; tags: string[]; body: string; nested: { a: number; b?: number } };
const ItemShape = yShape.object({ tags: yShape.list, body: yShape.text });

function attached<T>(build: (root: Y.Map<unknown>) => T): { doc: Y.Doc; value: T } {
  const doc = new Y.Doc();
  return { doc, value: build(doc.getMap("root")) };
}

describe("toY", () => {
  it("lays out values according to the shape", () => {
    const y = toY({ id: "x", tags: ["a"], body: "hi", nested: { a: 1, b: undefined } }, ItemShape);
    expect(y).toBeInstanceOf(Y.Map);
    const { value: item } = attached((root) => {
      root.set("item", y);
      return root.get("item");
    });
    expect(item).toBeInstanceOf(Y.Map);
    const map = item as Y.Map<unknown>;
    expect(map.get("tags")).toBeInstanceOf(Y.Array);
    expect(map.get("body")).toBeInstanceOf(Y.Text);
    expect(map.get("nested")).toEqual({ a: 1 });
    expect(map.toJSON()).toEqual({ id: "x", tags: ["a"], body: "hi", nested: { a: 1 } });
  });

  it("rejects values that do not match the shape", () => {
    expect(() => toY(1, yShape.text)).toThrow(TypeError);
    expect(() => toY("x", yShape.list)).toThrow(TypeError);
    expect(() => toY([], yShape.record(yShape.value))).toThrow(TypeError);
    expect(() => toY(null, ItemShape)).toThrow(TypeError);
  });
});

describe("ObjectAccessor and ListAccessor", () => {
  it("reads and writes typed fields, lists and texts", () => {
    const { value: item } = attached((root) => {
      root.set("item", toY({ id: "x", tags: ["a"], body: "hi", nested: { a: 1 } }, ItemShape));
      return new ObjectAccessor<Item, typeof ItemShape>(
        root.get("item") as Y.Map<unknown>,
        ItemShape,
      );
    });
    expect(item.text("body")?.toJSON()).toBe("hi");
    item.set("body", "replaced", "user");
    expect(item.text("body")).toBeInstanceOf(Y.Text);
    expect(item.get("body")).toBe("replaced");

    const tags = item.list("tags");
    expect(tags).toBeInstanceOf(ListAccessor);
    tags?.insert(0, ["first"], "user");
    tags?.push(["last"], "user");
    expect(tags?.toArray()).toEqual(["first", "a", "last"]);
    expect(tags?.get(1)).toBe("a");
    expect(tags?.get(9)).toBeUndefined();
    expect(tags?.indexOf("last")).toBe(2);
  });

  it("returns undefined for a missing or mistyped nested shared type", () => {
    const { value: item } = attached((root) => {
      root.set("item", new Y.Map([["tags", "not a list"]]));
      return new ObjectAccessor<Item, typeof ItemShape>(
        root.get("item") as Y.Map<unknown>,
        ItemShape,
      );
    });
    expect(item.list("tags")).toBeUndefined();
    expect(item.text("body")).toBeUndefined();
  });

  it("throws when writing through a detached type", () => {
    const item = new ObjectAccessor<Item, typeof ItemShape>(new Y.Map(), ItemShape);
    expect(() => item.set("id", "y", "user")).toThrow(/not attached/);
  });
});

describe("origins", () => {
  it("recognizes only known origins", () => {
    expect(isDocOrigin("agent")).toBe(true);
    expect(isDocOrigin("remote")).toBe(false);
    expect(isDocOrigin(null)).toBe(false);
  });

  it("passes the origin to the transaction and keeps the outer one when nested", () => {
    const doc = new Y.Doc();
    const origins: (DocOrigin | undefined)[] = [];
    doc.on("afterTransaction", (tx: Y.Transaction) => origins.push(transactionOrigin(tx)));
    transact(doc, "agent", () => {
      transact(doc, "user", () => doc.getMap("m").set("a", 1));
    });
    expect(origins).toEqual(["agent"]);
  });
});
