import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_EPOCH } from "./determinism";
import { prepareSnapshot, runSnapshot } from "./run";
import type { Action, Snapshot } from "@virta/schema";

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

function get<T extends Element = HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`missing ${selector}`);
  return element;
}

const PAGE_SCRIPT = `
  const out = document.createElement("p");
  out.dataset.vid = "out00000";
  out.textContent = Math.random() + " " + new Date().toISOString();
  document.body.append(out);
  setTimeout(() => {
    const late = document.createElement("p");
    late.textContent = "late " + Date.now() + " " + Math.random();
    document.body.append(late);
  }, 300);
`;

function blankFrame(): Window {
  const iframe = document.createElement("iframe");
  document.body.append(iframe);
  mounted.push(iframe);
  return iframe.contentWindow as Window;
}

function runPageScript(doc: Document, code: string): void {
  const script = doc.createElement("script");
  script.textContent = code;
  doc.body.append(script);
}

const snapshot = (id: string, actions: unknown[]) =>
  ({ id, actions }) as Pick<Snapshot, "id" | "actions">;

/**
 * Loads the page in a fresh frame as the runtime does: the snapshot is prepared at document
 * start, the page script runs, then the snapshot replays.
 */
async function replay(snapshotId: string): Promise<string> {
  const win = blankFrame();
  const prepared = prepareSnapshot(
    win,
    snapshot(snapshotId, [
      { t: "wait", ms: 300 },
      { t: "setClass", target: { vid: "out00000" }, add: ["shown"] },
    ]),
    { deterministic: true },
  );
  runPageScript(win.document, PAGE_SCRIPT);
  const result = await prepared.run();
  expect(result.failure).toBeUndefined();
  return win.document.body.innerHTML;
}

describe("runSnapshot", () => {
  it("renders a page using Math.random() and new Date() identically across two replays", async () => {
    const first = await replay("snapshot-1");
    const second = await replay("snapshot-1");
    expect(second).toBe(first);
    expect(first).toContain(new Date(DEFAULT_EPOCH).toISOString());
    expect(first).toContain(`late ${DEFAULT_EPOCH + 300} `);
    expect(first).toContain('class="shown"');
    expect(await replay("snapshot-2")).not.toBe(first);
  });

  it("counts the same animation frames across a wait, visible or throttled", async () => {
    const counts: number[] = [];
    for (const hidden of [false, true]) {
      const win = blankFrame();
      // A frame that is not displayed gets no native animation frames at all.
      if (hidden) (win.frameElement as HTMLIFrameElement).style.display = "none";
      const prepared = prepareSnapshot(win, snapshot("snapshot-1", [{ t: "wait", ms: 300 }]), {
        deterministic: true,
      });
      runPageScript(
        win.document,
        "window.frameCount = 0; requestAnimationFrame(function loop() { window.frameCount++; requestAnimationFrame(loop); });",
      );
      expect((await prepared.run()).failure).toBeUndefined();
      counts.push((win as Window & { frameCount: number }).frameCount);
    }
    // Two settling frames before the actions (32 ms), then 300 ms of waiting: 20 frames.
    expect(counts).toEqual([20, 20]);
  });

  it("leaves the page on real time when it is not deterministic", async () => {
    const win = blankFrame() as Window & typeof globalThis;
    const random = Object.getOwnPropertyDescriptor(win.Math, "random");
    const prepared = prepareSnapshot(win, snapshot("snapshot-1", []), { deterministic: false });
    expect(Object.getOwnPropertyDescriptor(win.Math, "random")).toEqual(random);
    expect(Math.abs(win.Date.now() - Date.now())).toBeLessThan(1000);
    expect((await prepared.run()).failure).toBeUndefined();
  });

  it("stops at a failing action and reports its index", async () => {
    mount('<div data-vid="aaaaaaaa"></div><div data-vid="bbbbbbbb"></div>');
    const result = await runSnapshot(document, {
      actions: [
        { t: "setClass", target: { vid: "aaaaaaaa" }, add: ["one"] },
        { t: "teleport" },
        { t: "click", target: { vid: "zzzzzzzz" } },
        { t: "setClass", target: { vid: "bbbbbbbb" }, add: ["two"] },
      ] as Action[],
    });
    expect(result.failure).toEqual({ actionIndex: 2, reason: "target not found: zzzzzzzz" });
    expect(result.warnings).toEqual([{ kind: "unknown", t: "teleport", actionIndex: 1 }]);
    expect(get('[data-vid="aaaaaaaa"]').className).toBe("one");
    expect(get('[data-vid="bbbbbbbb"]').className).toBe("");
    expect(result.size.width).toBeGreaterThan(0);
  });

  it("reports repairs with the index of their action", async () => {
    mount('<button data-vid="cccccccc">Save</button>');
    const result = await runSnapshot(document, {
      actions: [
        { t: "wait", ms: 0 },
        {
          t: "setAttr",
          target: { vid: "gone0000", fallback: { text: "Save" } },
          name: "x",
          value: "1",
        },
      ] as Action[],
    });
    expect(result.repairs).toEqual([{ actionIndex: 1, proposedVid: "cccccccc" }]);
  });

  it("leaves no intermediate transition or animation state in the final DOM", async () => {
    mount(`
      <style>
        #fade { opacity: 0; transition: opacity 3s linear; }
        #fade.on { opacity: 1; }
        #grow { width: 10px; height: 10px; }
        #grow.on { animation: grow 3s linear forwards; }
        @keyframes grow { to { width: 200px; } }
      </style>
      <div id="fade" data-vid="dddddddd"></div>
      <div id="grow" data-vid="eeeeeeee"></div>
    `);
    const result = await runSnapshot(document, {
      actions: [
        { t: "setClass", target: { vid: "dddddddd" }, add: ["on"] },
        { t: "setClass", target: { vid: "eeeeeeee" }, add: ["on"] },
        // Records the opacity the next actions would see, while the replay runs.
        {
          t: "eval",
          code: 'const fade = document.getElementById("fade"); fade.dataset.during = getComputedStyle(fade).opacity;',
        },
      ] as Action[],
    });
    expect(result.failure).toBeUndefined();
    expect(get("#fade").dataset.during).toBe("1");
    expect(getComputedStyle(get("#fade")).opacity).toBe("1");
    expect(get("#fade").getAnimations()).toEqual([]);
    expect(getComputedStyle(get("#grow")).width).toBe("200px");
    expect(
      get("#grow")
        .getAnimations()
        .map((animation) => animation.playState),
    ).toEqual(["finished"]);
    expect(document.querySelector("style[data-virta-replay]")).toBeNull();
    // Transitions are back once the replay is over.
    get("#fade").classList.remove("on");
    expect(get("#fade").getAnimations()).toHaveLength(1);
  });

  it("holds infinite animations paused at their start", async () => {
    mount(`
      <style>
        #spin.on { animation: spin 1s linear infinite; }
        @keyframes spin { to { transform: rotate(360deg); } }
      </style>
      <div id="spin" data-vid="ffffffff"></div>
    `);
    const result = await runSnapshot(document, {
      actions: [{ t: "setClass", target: { vid: "ffffffff" }, add: ["on"] }] as Action[],
    });
    expect(result.failure).toBeUndefined();
    const [animation] = get("#spin").getAnimations();
    expect(animation?.playState).toBe("paused");
    expect(animation?.currentTime).toBe(0);
    expect(getComputedStyle(get("#spin")).transform).toBe("matrix(1, 0, 0, 1, 0, 0)");
  });
});
