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
