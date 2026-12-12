import { afterEach, expect, it, vi } from "vitest";
import { createPrototype } from "./prototype";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("anchors delay to load, fires once across binding refreshes and cancels on exit", () => {
  vi.useFakeTimers();
  const events = new EventTarget();
  const win = Object.assign(events, {
    document: { readyState: "loading" },
    performance,
    setTimeout,
    clearTimeout,
  });
  const post = vi.fn();
  const configure = createPrototype(win as unknown as Window, post);
  const binding = { flowId: "delay0000001", vid: "button01", trigger: "after-delay", delayMs: 100 };
  configure([binding]);
  vi.advanceTimersByTime(200);
  expect(post).not.toHaveBeenCalled();
  events.dispatchEvent(new Event("load"));
  vi.advanceTimersByTime(70);
  configure([binding]);
  vi.advanceTimersByTime(29);
  expect(post).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(post).toHaveBeenCalledExactlyOnceWith({ type: "flow:trigger", flowId: binding.flowId });
  configure([binding, { ...binding, flowId: "delay0000002", delayMs: 500 }]);
  vi.advanceTimersByTime(10);
  configure(null);
  vi.advanceTimersByTime(500);
  expect(post).toHaveBeenCalledTimes(1);
});

it("fires a keydown flow once per press and ignores auto-repeat", () => {
  vi.useFakeTimers();
  class Target extends EventTarget {
    getAttribute(name: string) {
      return name === "data-vid" ? "button01" : null;
    }
  }
  class Keydown extends Event {
    readonly key = "Enter";
    constructor(readonly repeat: boolean) {
      super("keydown");
    }
  }
  vi.stubGlobal("Element", Target);
  vi.stubGlobal("KeyboardEvent", Keydown);
  const win = Object.assign(new Target(), {
    document: { readyState: "complete" },
    performance,
    setTimeout,
    clearTimeout,
  });
  const post = vi.fn();
  const configure = createPrototype(win as unknown as Window, post);
  configure([{ flowId: "key000000001", vid: "button01", trigger: "keydown" }]);
  win.dispatchEvent(new Keydown(false));
  win.dispatchEvent(new Keydown(true));
  vi.runAllTimers();
  expect(post).toHaveBeenCalledExactlyOnceWith({ type: "flow:trigger", flowId: "key000000001" });
});

it("cancels only unclaimed viewer shortcuts and respects explicit bindings", () => {
  vi.useFakeTimers();
  class Target extends EventTarget {
    getAttribute() {
      return "button01";
    }
    closest() {
      return null;
    }
  }
  class Keydown extends Event {
    constructor(
      readonly key: string,
      options: KeyboardEventInit = {},
    ) {
      super("keydown", { cancelable: true, bubbles: true });
      Object.assign(this, options);
    }
  }
  vi.stubGlobal("Element", Target);
  vi.stubGlobal("KeyboardEvent", Keydown);
  const win = Object.assign(new Target(), {
    document: { readyState: "complete" },
    performance,
    setTimeout,
    clearTimeout,
  });
  const post = vi.fn();
  const configure = createPrototype(win as unknown as Window, post);
  configure([]);
  const claimed = new Keydown("Escape");
  claimed.preventDefault();
  win.dispatchEvent(claimed);
  for (const options of [
    { shiftKey: true },
    { ctrlKey: true },
    { altKey: true },
    { metaKey: true },
    { repeat: true },
    { isComposing: true },
  ])
    expect(win.dispatchEvent(new Keydown("ArrowLeft", options))).toBe(true);
  expect(win.dispatchEvent(new Keydown("Enter"))).toBe(true);
  for (const key of ["ArrowLeft", "R", "Escape"])
    expect(win.dispatchEvent(new Keydown(key))).toBe(false);
  vi.runAllTimers();
  expect(post.mock.calls).toEqual([
    [{ type: "flow:key", key: "ArrowLeft" }],
    [{ type: "flow:key", key: "r" }],
    [{ type: "flow:key", key: "Escape" }],
  ]);
  post.mockClear();
  configure([{ flowId: "key000000001", vid: "button01", trigger: "keydown", key: "r" }]);
  expect(win.dispatchEvent(new Keydown("r"))).toBe(true);
  vi.runAllTimers();
  expect(post).toHaveBeenCalledExactlyOnceWith({ type: "flow:trigger", flowId: "key000000001" });
});

it("reports a miss after page logic, but never for a click on a bound descendant", () => {
  vi.useFakeTimers();
  class Target extends EventTarget {
    parentElement: Target | null = null;
    closest() {
      return null;
    }
    getAttribute() {
      return this.parentElement ? null : "button01";
    }
  }
  vi.stubGlobal("Element", Target);
  vi.stubGlobal("KeyboardEvent", class extends Event {});
  const win = Object.assign(new Target(), {
    document: { readyState: "complete" },
    performance,
    setTimeout,
    clearTimeout,
  });
  const post = vi.fn();
  const configure = createPrototype(win as unknown as Window, post);
  win.parentElement = new Target();
  const click = { flowId: "click0000001", vid: "button01", trigger: "click" };
  configure([click]);
  win.dispatchEvent(new Event("click"));
  vi.runAllTimers();
  expect(post).toHaveBeenCalledExactlyOnceWith({ type: "flow:trigger", flowId: click.flowId });
  post.mockClear();
  configure([]);
  win.addEventListener("click", (event) => event.preventDefault());
  expect(win.dispatchEvent(new Event("click", { cancelable: true }))).toBe(false);
  expect(post).not.toHaveBeenCalled();
  vi.runAllTimers();
  expect(post).toHaveBeenCalledExactlyOnceWith({ type: "flow:miss" });
});
