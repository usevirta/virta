import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import {
  ACCESS_EVENTS_CHANNEL,
  parseAccessChanged,
  publishAccessChanged,
  subscribeAccessEvents,
  type AccessEventSubscriber,
} from "./index";

const userId = "0b0f0f0e-4a52-4a8e-9a3b-8f1c2d3e4f50";
const projectId = "6f1c2d3e-4f50-4a8e-9a3b-0b0f0f0e4a52";

describe("access events", () => {
  it("parses valid events and ignores anything else", () => {
    expect(parseAccessChanged(JSON.stringify({ userId }))).toEqual({ userId });
    expect(parseAccessChanged(JSON.stringify({ projectId, userId }))).toEqual({
      projectId,
      userId,
    });
    expect(parseAccessChanged("{}")).toBeNull();
    expect(parseAccessChanged(JSON.stringify({ userId: "not-a-uuid" }))).toBeNull();
    expect(parseAccessChanged("not json")).toBeNull();
  });

  it("validates before publishing", async () => {
    const publish = vi.fn(() => Promise.resolve(1));
    await publishAccessChanged({ publish }, { projectId });
    expect(publish).toHaveBeenCalledExactlyOnceWith(
      ACCESS_EVENTS_CHANNEL,
      JSON.stringify({ projectId }),
    );
    await expect(publishAccessChanged({ publish }, {})).rejects.toThrow();
  });

  it("delivers valid events of its channel only", async () => {
    const emitter = new EventEmitter();
    const subscriber = Object.assign(emitter, {
      subscribe: vi.fn(() => Promise.resolve(1)),
      unsubscribe: vi.fn(() => Promise.resolve(1)),
    }) as unknown as AccessEventSubscriber;
    const received: unknown[] = [];
    const stop = await subscribeAccessEvents(subscriber, (event) => received.push(event), "c");
    emitter.emit("message", "c", JSON.stringify({ userId }));
    emitter.emit("message", "other", JSON.stringify({ userId }));
    emitter.emit("message", "c", "{}");
    await stop();
    emitter.emit("message", "c", JSON.stringify({ projectId }));
    expect(received).toEqual([{ userId }]);
  });
});
