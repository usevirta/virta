import { afterEach, describe, expect, it } from "vitest";
import { runAction, TargetNotFoundError } from "./dispatch";
import type { ActionReport } from "./dispatch";
import type { Action } from "@virta/schema";

const mounted: Element[] = [];
afterEach(() => {
  for (const element of mounted.splice(0)) element.remove();
});

function mount(html: string): HTMLElement {
  const container = document.createElement("div");
  container.innerHTML = html;
  document.body.append(container);
  mounted.push(container);
  return container;
}

/** Runs the actions in order, as the replay does, collecting the reports. */
async function runAll(actions: Action[]): Promise<ActionReport[]> {
  const reports: ActionReport[] = [];
  for (const action of actions) reports.push(await runAction(document, action));
  return reports;
}

describe("runAction", () => {
  it("skips and reports an unknown action, and the sequence continues", async () => {
    mount('<div data-vid="aaaaaaaa"></div>');
    const reports = await runAll([
      { t: "teleport", to: "mars" },
      { t: "setClass", target: { vid: "aaaaaaaa" }, add: ["done"] },
    ]);
    expect(reports[0]).toEqual({ repairs: [], warnings: [{ kind: "unknown", t: "teleport" }] });
    expect(reports[1]).toEqual({ repairs: [], warnings: [] });
    expect(document.querySelector('[data-vid="aaaaaaaa"]')?.className).toBe("done");
  });

  it("throws a typed error when a target is not found", async () => {
    const running = runAction(document, { t: "click", target: { vid: "zzzzzzzz" } });
    await expect(running).rejects.toBeInstanceOf(TargetNotFoundError);
    await expect(running).rejects.toMatchObject({ target: { vid: "zzzzzzzz" } });
  });

  it("collects repair proposals of targets found through a fallback", async () => {
    mount('<button data-vid="bbbbbbbb">Save</button><p data-vid="cccccccc">Saved</p>');
    const fallback = (text: string) => ({ vid: "gone0000", fallback: { text } });
    const reports = await runAll([
      { t: "drag", from: fallback("Save"), to: fallback("Saved") },
      { t: "wait", for: { target: fallback("Saved"), state: "visible" } },
    ]);
    expect(reports.map((report) => report.repairs)).toEqual([
      ["bbbbbbbb", "cccccccc"],
      ["cccccccc"],
    ]);
  });

  it("dispatches the page-level actions", async () => {
    mount(
      '<div data-vid="dddddddd" style="height:50px;overflow:auto"><div style="height:500px"></div></div>',
    );
    const items = new Map<string, string>();
    const storage = {
      local: {
        setItem: (key: string, value: string) => void items.set(key, value),
        removeItem: (key: string) => void items.delete(key),
      },
    };
    const box = document.querySelector('[data-vid="dddddddd"]') as HTMLElement;
    for (const action of [
      { t: "scroll", target: { vid: "dddddddd" }, y: 40 },
      { t: "setAttr", target: { vid: "dddddddd" }, name: "aria-busy", value: "true" },
      { t: "setStorage", area: "local", key: "k", value: "v" },
      { t: "wait", ms: 1 },
    ] as Action[])
      await runAction(document, action, { storage });
    expect(box.scrollTop).toBe(40);
    expect(box.getAttribute("aria-busy")).toBe("true");
    expect(items.get("k")).toBe("v");
  });

  it("warns about eval code that ran and forces states without a warning", async () => {
    mount('<button data-vid="eeeeeeee">Go</button>');
    const [ran, forced] = await runAll([
      { t: "eval", code: "window.virtaEvalRan = true" },
      { t: "forceState", target: { vid: "eeeeeeee" }, states: ["hover"] },
    ]);
    expect(ran?.warnings).toEqual([{ kind: "eval", t: "eval" }]);
    const win = window as Window & { virtaEvalRan?: boolean };
    expect(win.virtaEvalRan).toBe(true);
    delete win.virtaEvalRan;
    expect(forced).toEqual({ repairs: [], warnings: [] });
    expect(document.querySelector('[data-vid="eeeeeeee"]')?.classList).toContain(
      "virta-force-hover",
    );
  });
});
