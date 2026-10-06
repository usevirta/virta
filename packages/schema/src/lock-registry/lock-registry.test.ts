import { describe, expect, it } from "vitest";
import { ValidationError } from "../errors";
import { LOCK_EVENTS_CHANNEL, type LockEvent } from "../locks";
import { LockRegistry, subscribeLockEvents, type LockSubscriber } from "./index";

const event: LockEvent = {
  type: "expired",
  projectId: "0b0f0f0e-4a52-4a8e-9a3b-8f1c2d3e4f50",
  objectId: "1b0f0f0e-4a52-4a8e-9a3b-8f1c2d3e4f50",
  holder: null,
  by: null,
  at: 1,
};

function fakeSubscriber() {
  let listener: ((channel: string, message: string) => void) | undefined;
  const subscriber: LockSubscriber = {
    subscribe: () => Promise.resolve(1),
    unsubscribe: () => Promise.resolve(1),
    on: (_event, l) => {
      listener = l;
    },
    off: () => {
      listener = undefined;
    },
  };
  return { subscriber, emit: (channel: string, message: string) => listener?.(channel, message) };
}

describe("lock registry", () => {
  it("rejects malformed ids before touching Redis", async () => {
    const registry = new LockRegistry({ eval: () => Promise.reject(new Error("unreachable")) });
    await expect(registry.get("nope", "nope")).rejects.toBeInstanceOf(ValidationError);
  });

  it("delivers only valid events from its channel", async () => {
    const { subscriber, emit } = fakeSubscriber();
    const received: LockEvent[] = [];
    await subscribeLockEvents(subscriber, (e) => received.push(e));
    emit(LOCK_EVENTS_CHANNEL, JSON.stringify(event));
    emit(LOCK_EVENTS_CHANNEL, "not json");
    emit(LOCK_EVENTS_CHANNEL, JSON.stringify({ type: "bogus" }));
    emit("other", JSON.stringify(event));
    expect(received).toEqual([event]);
  });
});
