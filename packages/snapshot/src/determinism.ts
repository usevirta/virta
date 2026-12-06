/**
 * Deterministic `Date`, `Math.random` and timers for snapshot replays (05 · Execution), used when
 * `Page.deterministic` is on. Install it in the frame before any page script runs.
 */

/** 2025-01-01T09:00:00Z: the time a deterministic page starts at. */
export const DEFAULT_EPOCH = Date.UTC(2025, 0, 1, 9);

/** Seeded PRNG (mulberry32): numbers in [0, 1), the same sequence for the same seed everywhere. */
export function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A 32-bit seed from a number or a string such as a snapshot id (FNV-1a). */
export function seedFrom(value: number | string): number {
  if (typeof value === "number") return value >>> 0;
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 0x01000193);
  return hash >>> 0;
}

export interface VirtualClock {
  /** Current page time, in ms since the Unix epoch. */
  now: () => number;
  /**
   * Moves page time forward, running the timers that fall due in order of due time (then
   * creation) and the animation frames every 16 ms, each in its own task. `advance(0)` runs the
   * timers already due.
   */
  advance: (ms: number) => Promise<void>;
}

export interface Determinism {
  clock: VirtualClock;
  /**
   * Back to real time: the native `Date`, `Math.random`, `performance.now`, timers and
   * `requestAnimationFrame` return, and wrappers the page kept delegate to them. Pending timers
   * continue natively for what remains of their delay, pending frames on the next native frame;
   * the clear and cancel functions keep a wrapper that also reaches them until they are all
   * done, then become native as well.
   */
  release: () => void;
}

export interface DeterminismOptions {
  seed: number | string;
  /** Start time of the page clock; defaults to `DEFAULT_EPOCH`. */
  epoch?: number;
}

interface Timer {
  id: number;
  due: number;
  ms: number;
  repeat: boolean;
  /** Nesting level, for the 4 ms clamp browsers apply past 5 levels. */
  level: number;
  callback: (...args: unknown[]) => void;
  args: unknown[];
}

type Scope = Window & typeof globalThis;

/** Interval of animation frames on the virtual clock, in ms. */
export const FRAME_MS = 16;

const TIMER_CLEARS = ["clearTimeout", "clearInterval"] as const;
const FRAME_CLEARS = ["cancelAnimationFrame"] as const;
const GLOBALS = [
  "setTimeout",
  "setInterval",
  "requestAnimationFrame",
  ...TIMER_CLEARS,
  ...FRAME_CLEARS,
] as const;

function restore(target: object, name: string, descriptor: PropertyDescriptor | undefined): void {
  if (descriptor) Object.defineProperty(target, name, descriptor);
  else Reflect.deleteProperty(target, name);
}

function replace(target: object, name: string, value: unknown): void {
  Object.defineProperty(target, name, { value, configurable: true, writable: true });
}

/**
 * Makes `win` deterministic: `Math.random` becomes a seeded PRNG; `Date`, `performance.now`,
 * `setTimeout`, `setInterval` and `requestAnimationFrame` follow a virtual clock. Page time
 * starts at the epoch (`performance.now()` at 0) and only moves through `clock.advance`:
 * timers and animation frames (every 16 ms of page time) never run on their own, so the state a
 * replay reaches does not depend on how fast the machine is or how often the frame paints.
 * Nested timers are clamped to 4 ms past 5 levels as in browsers, so zero-delay loops end. Ids
 * are taken from the native id sequences, so they never collide with native ones. String
 * handlers, which would need `eval`, never run.
 */
export function installDeterminism(
  win: Window,
  { seed, epoch = DEFAULT_EPOCH }: DeterminismOptions,
): Determinism {
  const scope = win as Scope;
  const perf = scope.performance;
  const saved = {
    Date: scope.Date,
    random: Object.getOwnPropertyDescriptor(scope.Math, "random"),
    now: Object.getOwnPropertyDescriptor(perf, "now"),
    globals: new Map(GLOBALS.map((name) => [name, Object.getOwnPropertyDescriptor(scope, name)])),
  };
  const native = {
    Date: scope.Date,
    now: perf.now.bind(perf),
    setTimeout: scope.setTimeout.bind(scope),
    setInterval: scope.setInterval.bind(scope),
    clearTimeout: scope.clearTimeout.bind(scope),
    requestAnimationFrame: scope.requestAnimationFrame.bind(scope),
    cancelAnimationFrame: scope.cancelAnimationFrame.bind(scope),
    MessageChannel: scope.MessageChannel,
  };
  let virtual = true;
  let elapsed = 0;
  let nesting = 0;
  const pending = new Map<number, Timer>();
  const frames = new Map<number, FrameRequestCallback>();
  /** Timers and frames created on the virtual clock and handed to native ones by `release`. */
  const handedTimers = new Map<number, number>();
  const handedFrames = new Map<number, number>();

  const now = () => (virtual ? epoch + elapsed : native.Date.now());
  const restoreGlobals = (names: readonly (typeof GLOBALS)[number][]) => {
    for (const name of names) restore(scope, name, saved.globals.get(name));
  };

  replace(scope.Math, "random", createRandom(seedFrom(seed)));
  replace(perf, "now", () => (virtual ? elapsed : native.now()));
  scope.Date = new Proxy(native.Date, {
    construct: (target, args, newTarget) =>
      Reflect.construct(target, args.length > 0 ? args : [now()], newTarget) as object,
    apply: () => new native.Date(now()).toString(),
    get: (target, key) => (key === "now" ? now : (Reflect.get(target, key) as unknown)),
  });

  // Wrappers cached by the page keep working after `release`: they delegate to native then.
  const schedule = (handler: unknown, delay: unknown, args: unknown[], repeat: boolean) => {
    if (!virtual) {
      const start = repeat ? native.setInterval : native.setTimeout;
      return start(handler as TimerHandler, delay as number | undefined, ...args);
    }
    // A fresh id from the native sequence, which never hands it out again.
    const id = native.setTimeout(() => {}, 0);
    native.clearTimeout(id);
    const level = nesting + 1;
    const requested = Math.max(0, Number(delay) || 0);
    const ms = level > 5 ? Math.max(4, requested) : requested;
    const callback = typeof handler === "function" ? (handler as Timer["callback"]) : () => {};
    pending.set(id, { id, due: elapsed + ms, ms, repeat, level, callback, args });
    return id;
  };
  const clearTimer = (id?: number) => {
    if (id === undefined || pending.delete(id)) return;
    const nativeId = handedTimers.get(id);
    native.clearTimeout(nativeId ?? id);
    if (nativeId !== undefined) forgetTimer(id);
  };
  const forgetTimer = (id: number) => {
    handedTimers.delete(id);
    if (!virtual && handedTimers.size === 0) restoreGlobals(TIMER_CLEARS);
  };
  const requestFrame = (callback: FrameRequestCallback) => {
    if (!virtual) return native.requestAnimationFrame(callback);
    const id = native.requestAnimationFrame(() => {});
    native.cancelAnimationFrame(id);
    frames.set(id, callback);
    return id;
  };
  const cancelFrame = (id: number) => {
    if (frames.delete(id)) return;
    const nativeId = handedFrames.get(id);
    native.cancelAnimationFrame(nativeId ?? id);
    if (nativeId !== undefined) forgetFrame(id);
  };
  const forgetFrame = (id: number) => {
    handedFrames.delete(id);
    if (!virtual && handedFrames.size === 0) restoreGlobals(FRAME_CLEARS);
  };
  replace(scope, "setTimeout", (handler: unknown, delay?: unknown, ...args: unknown[]) =>
    schedule(handler, delay, args, false),
  );
  replace(scope, "setInterval", (handler: unknown, delay?: unknown, ...args: unknown[]) =>
    schedule(handler, delay, args, true),
  );
  replace(scope, "clearTimeout", clearTimer);
  replace(scope, "clearInterval", clearTimer);
  replace(scope, "requestAnimationFrame", requestFrame);
  replace(scope, "cancelAnimationFrame", cancelFrame);

  const invoke = (call: () => void) => {
    try {
      call();
    } catch (error) {
      // As for native callbacks: the page's error handling sees it and the clock goes on.
      scope.reportError(error);
    }
  };

  const nextDue = (limit: number): Timer | undefined => {
    let next: Timer | undefined;
    for (const timer of pending.values())
      if (timer.due <= limit && (!next || timer.due < next.due)) next = timer;
    return next;
  };
  const nextFrameAt = () => (Math.floor(elapsed / FRAME_MS) + 1) * FRAME_MS;

  const runTimer = (timer: Timer) => {
    elapsed = timer.due;
    if (timer.repeat) {
      timer.level++;
      timer.due += timer.level > 5 ? Math.max(4, timer.ms) : timer.ms;
    } else {
      pending.delete(timer.id);
    }
    nesting = timer.level;
    invoke(() => timer.callback.apply(win, timer.args));
    nesting = 0;
  };
  /** One animation frame: the callbacks requested before it, as in browsers. */
  const runFrame = (at: number) => {
    elapsed = at;
    for (const id of [...frames.keys()]) {
      const callback = frames.get(id);
      if (!callback) continue;
      frames.delete(id);
      invoke(() => callback(at));
    }
  };

  const yieldTask = () =>
    new Promise<void>((resolve) => {
      const channel = new native.MessageChannel();
      channel.port1.onmessage = () => resolve();
      channel.port2.postMessage(null);
    });

  const advance = async (ms: number) => {
    const limit = elapsed + Math.max(0, ms);
    while (virtual) {
      const timer = nextDue(limit);
      const frameAt = frames.size > 0 ? nextFrameAt() : Infinity;
      if (frameAt <= limit && (!timer || frameAt < timer.due)) runFrame(frameAt);
      else if (timer) runTimer(timer);
      else break;
      await yieldTask();
    }
    if (virtual) elapsed = limit;
  };

  return {
    clock: { now, advance },
    release: () => {
      if (!virtual) return;
      virtual = false;
      scope.Date = saved.Date;
      restore(scope.Math, "random", saved.random);
      restore(perf, "now", saved.now);
      restoreGlobals(["setTimeout", "setInterval", "requestAnimationFrame"]);
      for (const timer of pending.values()) {
        const run = () => timer.callback.apply(win, timer.args);
        const first = native.setTimeout(() => {
          if (timer.repeat) handedTimers.set(timer.id, native.setInterval(run, timer.ms));
          else forgetTimer(timer.id);
          run();
        }, timer.due - elapsed);
        handedTimers.set(timer.id, first);
      }
      pending.clear();
      for (const [id, callback] of frames)
        handedFrames.set(
          id,
          native.requestAnimationFrame((time) => {
            forgetFrame(id);
            callback(time);
          }),
        );
      frames.clear();
      if (handedTimers.size === 0) restoreGlobals(TIMER_CLEARS);
      if (handedFrames.size === 0) restoreGlobals(FRAME_CLEARS);
    },
  };
}
