import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import {
  PROJECT_EVENTS_CHANNEL,
  parseCollabProjectEvent,
  parseProjectEventEnvelope,
  publishProjectEvent,
  subscribeProjectEvents,
  type ProjectEvent,
  type ProjectEventSubscriber,
} from "./index";

const projectId = "6f1c2d3e-4f50-4a8e-9a3b-0b0f0f0e4a52";
const event: ProjectEvent = { type: "asset_aliases", aliases: ["logo", "logo-dark"] };

describe("project events", () => {
  it("parses valid envelopes and ignores anything else", () => {
    expect(parseProjectEventEnvelope(JSON.stringify({ projectId, event }))).toEqual({
      projectId,
      event,
    });
    expect(parseProjectEventEnvelope(JSON.stringify({ projectId: "x", event }))).toBeNull();
    expect(
      parseProjectEventEnvelope(
        JSON.stringify({ projectId, event: { type: "asset_aliases", aliases: ["no spaces"] } }),
      ),
    ).toBeNull();
    expect(
      parseProjectEventEnvelope(JSON.stringify({ projectId, event: { type: "other" } })),
    ).toBeNull();
    expect(parseProjectEventEnvelope("not json")).toBeNull();
  });

  it("parses the stateless collab message", () => {
    expect(parseCollabProjectEvent(JSON.stringify({ type: "project_event", event }))).toEqual(
      event,
    );
    expect(parseCollabProjectEvent(JSON.stringify({ type: "access", readOnly: true }))).toBeNull();
    expect(parseCollabProjectEvent("{")).toBeNull();
  });

  it("validates before publishing", async () => {
    const publish = vi.fn(() => Promise.resolve(1));
    await publishProjectEvent({ publish }, { projectId, event });
    expect(publish).toHaveBeenCalledExactlyOnceWith(
      PROJECT_EVENTS_CHANNEL,
      JSON.stringify({ projectId, event }),
    );
    await expect(
      publishProjectEvent(
        { publish },
        { projectId, event: { type: "asset_aliases", aliases: [] } },
      ),
    ).rejects.toThrow();
  });

  it("delivers valid events of its channel only", async () => {
    const emitter = new EventEmitter();
    const subscriber = Object.assign(emitter, {
      subscribe: vi.fn(() => Promise.resolve(1)),
      unsubscribe: vi.fn(() => Promise.resolve(1)),
    }) as unknown as ProjectEventSubscriber;
    const received: unknown[] = [];
    const stop = await subscribeProjectEvents(subscriber, (value) => received.push(value), "c");
    emitter.emit("message", "c", JSON.stringify({ projectId, event }));
    emitter.emit("message", "other", JSON.stringify({ projectId, event }));
    emitter.emit("message", "c", "{}");
    await stop();
    emitter.emit("message", "c", JSON.stringify({ projectId, event }));
    expect(received).toEqual([{ projectId, event }]);
  });
});
