import { describe, expect, it, vi } from "vitest";
import { createFrameSlots } from "./frame-slots";

describe("live thumbnail slots", () => {
  it("keeps at most the cap live and hands a freed slot to the first card waiting", () => {
    const slots = createFrameSlots(2);
    const listener = vi.fn();
    slots.subscribe(listener);
    for (const id of ["a", "b", "c", "d"]) slots.request(id);
    expect(["a", "b", "c", "d"].map(slots.isLive)).toEqual([true, true, false, false]);
    // A waiting card that scrolls away leaves the queue.
    slots.release("c");
    slots.release("a");
    expect(["a", "b", "c", "d"].map(slots.isLive)).toEqual([false, true, false, true]);
    slots.request("b");
    expect(listener).toHaveBeenCalledTimes(3);
  });
});
