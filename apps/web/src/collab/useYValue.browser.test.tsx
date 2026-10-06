import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import * as Y from "yjs";
import { useYValue } from "./useYValue";

function Probe({
  map,
  field,
  onRender,
}: {
  map: Y.Map<unknown>;
  field: string;
  onRender: () => void;
}) {
  const value = useYValue(map, () => map.get(field) as string | undefined);
  onRender();
  return <output>{value ?? "none"}</output>;
}

describe("useYValue", () => {
  it("re-renders only when the observed value changes", async () => {
    const doc = new Y.Doc();
    const map = doc.getMap<unknown>("m");
    map.set("a", "one");
    let renders = 0;
    const screen = await render(
      <Probe
        map={map}
        field="a"
        onRender={() => {
          renders += 1;
        }}
      />,
    );
    await expect.element(screen.getByText("one")).toBeVisible();
    const initial = renders;

    map.set("b", "unrelated");
    map.set("a", "one");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(renders).toBe(initial);

    map.set("a", "two");
    await expect.element(screen.getByText("two")).toBeVisible();
    expect(renders).toBe(initial + 1);
  });

  it("keeps the previous value when a structural comparer says nothing changed", async () => {
    const doc = new Y.Doc();
    const list = doc.getArray<string>("l");
    list.push(["x", "y"]);
    const seen: string[][] = [];
    function Names() {
      const names = useYValue(
        list,
        () => list.toArray(),
        (a, b) => a.length === b.length && a.every((item, index) => item === b[index]),
      );
      if (names) seen.push(names);
      return <output>{names?.join(",")}</output>;
    }
    const screen = await render(<Names />);
    await expect.element(screen.getByText("x,y")).toBeVisible();
    const renders = seen.length;

    doc.transact(() => {
      list.delete(0, 2);
      list.push(["x", "y"]);
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(seen.length).toBe(renders);
  });

  it("stops observing on unmount and returns undefined without a target", async () => {
    const doc = new Y.Doc();
    const map = doc.getMap<unknown>("m");
    let calls = 0;
    function Probe2({ target }: { target: Y.Map<unknown> | null }) {
      const value = useYValue(target, () => {
        calls += 1;
        return map.size;
      });
      return <output>{value === undefined ? "nothing" : String(value)}</output>;
    }
    const empty = await render(<Probe2 target={null} />);
    await expect.element(empty.getByText("nothing")).toBeVisible();
    expect(calls).toBe(0);
    await empty.unmount();

    const screen = await render(<Probe2 target={map} />);
    await expect.element(screen.getByText("0")).toBeVisible();
    await screen.unmount();
    const before = calls;
    map.set("k", 1);
    expect(calls).toBe(before);
  });
});
