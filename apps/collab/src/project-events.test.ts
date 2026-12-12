import { EventEmitter } from "node:events";
import { PROJECT_EVENTS_CHANNEL } from "@virta/schema/project-events";
import { describe, expect, it, vi } from "vitest";
import { ProjectEventRelay, type ReconnectingSubscriber } from "./project-events";
import type { ConnectionContext } from "./auth";
import type { Connection, connectedPayload } from "@hocuspocus/server";

const projectId = "6f1c2d3e-4f50-4a8e-9a3b-0b0f0f0e4a52";
const otherProjectId = "0b0f0f0e-4a52-4a8e-9a3b-8f1c2d3e4f50";
const event = { type: "asset_aliases", aliases: ["logo"] } as const;

function fakeSubscriber() {
  const unsubscribe = vi.fn(() => Promise.resolve(1));
  const emitter = new EventEmitter();
  const subscriber = Object.assign(emitter, {
    subscribe: vi.fn(() => Promise.resolve(1)),
    unsubscribe,
  }) as unknown as ReconnectingSubscriber & EventEmitter;
  return { subscriber, unsubscribe };
}

function fakeConnection() {
  const closers: (() => void)[] = [];
  const connection = {
    sendStateless: vi.fn(),
    onClose: (callback: () => void) => {
      closers.push(callback);
    },
  };
  return {
    connection: connection as unknown as Connection<ConnectionContext>,
    sent: connection.sendStateless,
    close: () => {
      for (const callback of closers) callback();
    },
  };
}

function context(
  docKind: ConnectionContext["docKind"],
  owner: ConnectionContext["owner"],
): ConnectionContext {
  return { docKind, owner, docId: "d" } as unknown as ConnectionContext;
}

async function connect(
  relay: ProjectEventRelay,
  ctx: ConnectionContext,
  connection: Connection<ConnectionContext>,
) {
  await relay.extension.connected?.({
    context: ctx,
    connection,
  } as unknown as connectedPayload<ConnectionContext>);
}

const publish = (subscriber: EventEmitter, body: unknown, channel = PROJECT_EVENTS_CHANNEL) =>
  subscriber.emit("message", channel, JSON.stringify(body));

describe("project event relay", () => {
  it("sends each event to the root document connections of its project only", async () => {
    const { subscriber } = fakeSubscriber();
    const relay = new ProjectEventRelay(subscriber);
    await relay.start();
    const root = fakeConnection();
    const secondTab = fakeConnection();
    const page = fakeConnection();
    const library = fakeConnection();
    const other = fakeConnection();
    await connect(relay, context("project", { kind: "project", projectId }), root.connection);
    await connect(relay, context("project", { kind: "project", projectId }), secondTab.connection);
    await connect(relay, context("page", { kind: "project", projectId }), page.connection);
    await connect(
      relay,
      context("library", { kind: "library", libraryId: projectId }),
      library.connection,
    );
    await connect(
      relay,
      context("project", { kind: "project", projectId: otherProjectId }),
      other.connection,
    );
    expect(relay.size).toBe(3);

    publish(subscriber, { projectId, event });
    const payload = JSON.stringify({ type: "project_event", event });
    expect(root.sent).toHaveBeenCalledExactlyOnceWith(payload);
    expect(secondTab.sent).toHaveBeenCalledExactlyOnceWith(payload);
    expect(page.sent).not.toHaveBeenCalled();
    expect(library.sent).not.toHaveBeenCalled();
    expect(other.sent).not.toHaveBeenCalled();
  });

  it.each(["created", "replied", "resolved"])(
    "relays a %s thread event to the project socket",
    async (action) => {
      const { subscriber } = fakeSubscriber();
      const relay = new ProjectEventRelay(subscriber);
      await relay.start();
      const root = fakeConnection();
      await connect(relay, context("project", { kind: "project", projectId }), root.connection);
      const change = { type: "thread", threadId: otherProjectId, action };
      publish(subscriber, { projectId, event: change });
      expect(root.sent).toHaveBeenCalledExactlyOnceWith(
        JSON.stringify({ type: "project_event", event: change }),
      );
      await relay.stop();
    },
  );

  it("ignores invalid messages and other channels, and forgets closed connections", async () => {
    const { subscriber } = fakeSubscriber();
    const relay = new ProjectEventRelay(subscriber);
    await relay.start();
    const root = fakeConnection();
    await connect(relay, context("project", { kind: "project", projectId }), root.connection);

    publish(subscriber, { projectId, event: { type: "unknown" } });
    publish(subscriber, { projectId, event }, "other-channel");
    expect(root.sent).not.toHaveBeenCalled();

    root.close();
    expect(relay.size).toBe(0);
    publish(subscriber, { projectId, event });
    expect(root.sent).not.toHaveBeenCalled();
  });

  it("sends a resync to every project connection when the subscriber is ready again", async () => {
    const { subscriber } = fakeSubscriber();
    const relay = new ProjectEventRelay(subscriber);
    await relay.start();
    const root = fakeConnection();
    const other = fakeConnection();
    const page = fakeConnection();
    await connect(relay, context("project", { kind: "project", projectId }), root.connection);
    await connect(
      relay,
      context("project", { kind: "project", projectId: otherProjectId }),
      other.connection,
    );
    await connect(relay, context("page", { kind: "project", projectId }), page.connection);

    // A resync on the channel is not relayed: only a reconnection triggers one.
    publish(subscriber, { projectId, event: { type: "resync" } });
    expect(root.sent).not.toHaveBeenCalled();

    subscriber.emit("ready");
    const payload = JSON.stringify({ type: "project_event", event: { type: "resync" } });
    expect(root.sent).toHaveBeenCalledExactlyOnceWith(payload);
    expect(other.sent).toHaveBeenCalledExactlyOnceWith(payload);
    expect(page.sent).not.toHaveBeenCalled();

    await relay.stop();
    subscriber.emit("ready");
    expect(root.sent).toHaveBeenCalledTimes(1);
  });

  it("stops relaying after stop", async () => {
    const { subscriber, unsubscribe } = fakeSubscriber();
    const relay = new ProjectEventRelay(subscriber);
    await relay.start();
    const root = fakeConnection();
    await connect(relay, context("project", { kind: "project", projectId }), root.connection);
    await relay.stop();
    expect(unsubscribe).toHaveBeenCalledWith(PROJECT_EVENTS_CHANNEL);
    publish(subscriber, { projectId, event });
    expect(root.sent).not.toHaveBeenCalled();
  });
});
