import { describe, expect, it, vi } from "vitest";
import { createFrameSlots } from "./frame-slots";

describe("live thumbnail slots", () => {
  it("keeps at most the cap live and hands a freed slot to the first card waiting", () => {
    const slots = createFrameSlots(2);
    for (const id of ["a", "b", "c", "d"]) slots.request(id);
    expect(["a", "b", "c", "d"].map(slots.isLive)).toEqual([true, true, false, false]);
    // A waiting card that scrolls away leaves the queue.
    slots.release("c");
    slots.release("a");
    expect(["a", "b", "c", "d"].map(slots.isLive)).toEqual([false, true, false, true]);
  });

  it("notifies a burst of changes once, after it", async () => {
    const slots = createFrameSlots(1);
    const listener = vi.fn();
    slots.subscribe(listener);
    slots.request("a");
    slots.request("b");
    slots.release("a");
    slots.release("a");
    expect(slots.isLive("b")).toBe(true);
    expect(listener).not.toHaveBeenCalled();
    await vi.waitFor(() => {
      expect(listener).toHaveBeenCalledTimes(1);
    });
    slots.request("b");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("gives slots to higher priority first, taking them from lower priority holders", () => {
    const slots = createFrameSlots(2);
    const live = () => ["a", "b", "c", "d"].filter(slots.isLive);
    // Near the viewport only: first come, first served.
    slots.request("a", 0);
    slots.request("b", 0);
    expect(live()).toEqual(["a", "b"]);
    // In the viewport: takes the slot of the last near-only holder.
    slots.request("c", 1);
    expect(live()).toEqual(["a", "c"]);
    slots.request("d", 1);
    expect(live()).toEqual(["c", "d"]);
    // A holder leaving the viewport keeps its slot until someone of higher priority waits.
    slots.request("c", 0);
    expect(live()).toEqual(["c", "d"]);
    slots.request("a", 1);
    expect(live()).toEqual(["a", "d"]);
    // A freed slot goes to the best waiting: b and c are near only, b asked first.
    slots.release("d");
    expect(live()).toEqual(["a", "b"]);
  });

  it("does not notify again for a request or release that changes nothing", async () => {
    const slots = createFrameSlots(1);
    slots.request("a", 1);
    slots.request("b", 0);
    await new Promise((resolve) => setTimeout(resolve, 10));
    const listener = vi.fn();
    slots.subscribe(listener);
    for (let i = 0; i < 100; i++) {
      slots.request("a", 1);
      slots.request("b", 0);
      slots.release("missing");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(listener).not.toHaveBeenCalled();
  });
});
