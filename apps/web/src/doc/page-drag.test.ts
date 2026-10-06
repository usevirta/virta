import { PageId } from "@virta/schema";
import { describe, expect, it } from "vitest";
import {
  decodePageDrag,
  encodePageDrag,
  getPageDrag,
  hasPageDrag,
  PAGE_DRAG_TYPE,
  setPageDrag,
} from "./page-drag";

const payload = { pageId: PageId.parse("page00000001"), projectId: "p-1" };

function transfer() {
  const data = new Map<string, string>();
  return {
    setData: (type: string, value: string) => data.set(type, value),
    getData: (type: string) => data.get(type) ?? "",
    get types() {
      return [...data.keys()];
    },
  };
}

describe("page drag payload", () => {
  it("round-trips through the custom MIME type", () => {
    const dt = transfer();
    expect(hasPageDrag(dt)).toBe(false);
    setPageDrag(dt, payload);
    expect(hasPageDrag(dt)).toBe(true);
    expect(dt.types).toEqual([PAGE_DRAG_TYPE]);
    expect(getPageDrag(dt)).toEqual(payload);
  });

  it("rejects text that is not a page payload", () => {
    expect(decodePageDrag("")).toBeNull();
    expect(decodePageDrag("not json")).toBeNull();
    expect(decodePageDrag(JSON.stringify({ pageId: "x" }))).toBeNull();
    expect(decodePageDrag(encodePageDrag(payload))).toEqual(payload);
  });
});
