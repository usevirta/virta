import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_EPOCH, installDeterminism } from "./determinism";

const frames: HTMLIFrameElement[] = [];
afterEach(() => {
  for (const frame of frames.splice(0)) frame.remove();
});

type Scope = Window & typeof globalThis;

function blankWindow(): Scope {
  const iframe = document.createElement("iframe");
  document.body.append(iframe);
  frames.push(iframe);
  return iframe.contentWindow as Scope;
}

describe("installDeterminism", () => {
  it("freezes Date at the epoch until the clock advances", async () => {
    const win = blankWindow();
    const { clock } = installDeterminism(win, { seed: 1 });
    expect(win.Date.now()).toBe(DEFAULT_EPOCH);
    expect(new win.Date().getTime()).toBe(DEFAULT_EPOCH);
    expect(new win.Date() instanceof win.Date).toBe(true);
    expect(win.Date()).toBe(new win.Date(DEFAULT_EPOCH).toString());
    expect(new win.Date("2020-02-02T00:00:00Z").getTime()).toBe(Date.UTC(2020, 1, 2));
    expect(win.Date.UTC(2020, 0, 1)).toBe(Date.UTC(2020, 0, 1));
    await clock.advance(1500);
    expect(win.Date.now()).toBe(DEFAULT_EPOCH + 1500);
  });

  it("seeds Math.random", () => {
    const a = blankWindow();
    const b = blankWindow();
    installDeterminism(a, { seed: "snap" });
    installDeterminism(b, { seed: "snap" });
    expect([a.Math.random(), a.Math.random()]).toEqual([b.Math.random(), b.Math.random()]);
  });

  it("fires timers only on advance, in due order, at their due time", async () => {
    const win = blankWindow();
    const { clock } = installDeterminism(win, { seed: 1, epoch: 0 });
    const log: string[] = [];
    win.setTimeout(() => log.push(`b@${win.Date.now()}`), 20);
    win.setTimeout((name: string) => log.push(`${name}@${win.Date.now()}`), 10, "a");
    const cleared = win.setTimeout(() => log.push("cleared"), 5);
    win.clearTimeout(cleared);
    const tick = win.setInterval(() => log.push(`tick@${win.Date.now()}`), 15);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(log).toEqual([]);
    await clock.advance(30);
    win.clearInterval(tick);
    await clock.advance(100);
    expect(log).toEqual(["a@10", "tick@15", "b@20", "tick@30"]);
  });

  it("ends zero-delay timer loops with the nesting clamp", async () => {
    const win = blankWindow();
    const { clock } = installDeterminism(win, { seed: 1, epoch: 0 });
    let runs = 0;
    const loop = () => {
      runs++;
      win.setTimeout(loop, 0);
    };
    win.setTimeout(loop, 0);
    await clock.advance(0);
    expect(runs).toBe(5);
    await clock.advance(8);
    expect(runs).toBe(7);
  });

  it("puts performance.now and animation frame timestamps on the page clock", async () => {
    const win = blankWindow();
    const { clock } = installDeterminism(win, { seed: 1 });
    expect(win.performance.now()).toBe(0);
    await clock.advance(250);
    expect(win.performance.now()).toBe(250);
    const frame = new Promise<number>((resolve) => win.requestAnimationFrame(resolve));
    await clock.advance(16);
    expect(await frame).toBe(256);
  });

  it("runs animation frames every 16 ms of page time, however slowly the clock moves", async () => {
    const counts: number[] = [];
    for (const realDelay of [0, 60]) {
      const win = blankWindow();
      const { clock } = installDeterminism(win, { seed: 1 });
      const times: number[] = [];
      const loop = (time: number) => {
        times.push(time);
        win.requestAnimationFrame(loop);
      };
      win.requestAnimationFrame(loop);
      for (let step = 0; step < 6; step++) {
        await new Promise((resolve) => setTimeout(resolve, realDelay));
        await clock.advance(50);
      }
      expect(times.slice(0, 3)).toEqual([16, 32, 48]);
      counts.push(times.length);
    }
    expect(counts).toEqual([18, 18]);
  });

  it("cancels virtual animation frames", async () => {
    const win = blankWindow();
    const { clock } = installDeterminism(win, { seed: 1 });
    let ran = false;
    win.cancelAnimationFrame(win.requestAnimationFrame(() => (ran = true)));
    await clock.advance(50);
    expect(ran).toBe(false);
  });

  it("lets wrappers cached before release delegate to the native functions", async () => {
    const win = blankWindow();
    const { release } = installDeterminism(win, { seed: 1 });
    // What `const later = setTimeout` in a page script keeps.
    const cache = <T>(name: string) => Object.getOwnPropertyDescriptor(win, name)?.value as T;
    const cached = {
      setTimeout: cache<typeof setTimeout>("setTimeout"),
      setInterval: cache<typeof setInterval>("setInterval"),
      requestAnimationFrame: cache<typeof requestAnimationFrame>("requestAnimationFrame"),
    };
    release();
    const timeout = await new Promise<number>((resolve) => cached.setTimeout(resolve, 5, 1));
    expect(timeout).toBe(1);
    let ticks = 0;
    const interval = cached.setInterval(() => ticks++, 5);
    await new Promise((resolve) => setTimeout(resolve, 40));
    win.clearInterval(interval);
    expect(ticks).toBeGreaterThan(0);
    const time = await new Promise<number>((resolve) => cached.requestAnimationFrame(resolve));
    expect(time).toBeGreaterThan(0);
  });

  it("restores the native functions on release and hands pending timers over", async () => {
    const win = blankWindow();
    // A new frame's clock starts at zero; let it run so native times read as positive.
    await new Promise((resolve) => setTimeout(resolve, 20));
    const names = [
      "setTimeout",
      "setInterval",
      "clearTimeout",
      "clearInterval",
      "requestAnimationFrame",
      "cancelAnimationFrame",
    ] as const;
    const native = {
      Date: win.Date,
      random: Object.getOwnPropertyDescriptor(win.Math, "random"),
      globals: names.map((name) => Object.getOwnPropertyDescriptor(win, name)),
    };
    const { release } = installDeterminism(win, { seed: 1 });
    const fired = new Promise<number>((resolve) => win.setTimeout(resolve, 10, 1));
    const pending = win.setTimeout(() => {
      throw new Error("cleared timer ran");
    }, 10);
    const frame = new Promise<number>((resolve) => win.requestAnimationFrame(resolve));
    release();
    expect(win.Date).toBe(native.Date);
    expect(Object.getOwnPropertyDescriptor(win.Math, "random")).toEqual(native.random);
    expect(Object.getOwnPropertyDescriptor(win.performance, "now")).toBeUndefined();
    expect(Math.abs(win.Date.now() - Date.now())).toBeLessThan(1000);
    expect(win.performance.now()).toBeGreaterThan(0);
    // Timers and frames are native again; clearing still reaches the handed-over timers.
    for (const name of ["setTimeout", "setInterval", "requestAnimationFrame"] as const)
      expect(Object.getOwnPropertyDescriptor(win, name)).toEqual(
        native.globals[names.indexOf(name)],
      );
    win.clearTimeout(pending);
    expect(await fired).toBe(1);
    expect(await frame).toBeGreaterThan(0);
    // Nothing handed over remains: the clear functions are native too.
    expect(names.map((name) => Object.getOwnPropertyDescriptor(win, name))).toEqual(native.globals);
  });

  it("lets a saved native clearTimeout clear timers created after release", async () => {
    const win = blankWindow();
    const nativeClear = win.clearTimeout.bind(win);
    const { clock, release } = installDeterminism(win, { seed: 1 });
    const virtualId = win.setTimeout(() => {}, 5);
    await clock.advance(5);
    release();
    let ran = false;
    const id = win.setTimeout(() => (ran = true), 5);
    expect(id).toBeGreaterThan(virtualId);
    nativeClear(id);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(ran).toBe(false);
  });
});
