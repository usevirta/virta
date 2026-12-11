import { describe, expect, it } from "vitest";
import { elementAt, getComponentDrag, startComponentDrag } from "./component-drag";

describe("component drop", () => {
  it("finds the innermost source element under the point", () => {
    const rects = {
      main: [{ x: 0, y: 0, width: 400, height: 300 }],
      card: [{ x: 20, y: 20, width: 200, height: 100 }],
      part: [{ x: 30, y: 30, width: 20, height: 20 }],
    };
    // `part` was rendered by a component: it is not in the source.
    const tags = new Map([
      ["main", "main"],
      ["card", "div"],
    ]);
    expect(elementAt(rects, tags, { x: 35, y: 35 })?.vid).toBe("card");
    expect(elementAt(rects, tags, { x: 300, y: 200 })).toMatchObject({ vid: "main", tag: "main" });
    expect(elementAt(rects, tags, { x: 500, y: 10 })).toBeNull();
  });

  it("carries a component payload and ignores other drops", () => {
    const data = new Map<string, string>();
    const transfer = {
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? "",
    };
    startComponentDrag(transfer, { componentId: "comp00000001" as never, projectId: "p" });
    expect(getComponentDrag(transfer)).toEqual({ componentId: "comp00000001", projectId: "p" });
    expect(getComponentDrag({ getData: () => "not json" })).toBeNull();
  });
});
