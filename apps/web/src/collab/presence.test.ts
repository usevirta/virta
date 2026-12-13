import { createPresencePublisher, PRESENCE_FIELD, type NodeId } from "@virta/schema";
import { describe, expect, it, vi } from "vitest";
import {
  applyAwarenessUpdate,
  Awareness,
  encodeAwarenessUpdate,
  outdatedTimeout,
} from "y-protocols/awareness";
import * as Y from "yjs";
import { createSelectionStore } from "../canvas/selection/selection-store";
import { actor, presenceOn } from "../test/fake-presence";
import { createPeerStore, groupPeers, nodeSelectionSource, userActor } from "./presence";

const BOARD = "board0000001";

/** Two clients whose awareness updates are delivered to each other at once, as the server does. */
function linkedPair() {
  const a = new Awareness(new Y.Doc());
  const b = new Awareness(new Y.Doc());
  const relay = (from: Awareness, to: Awareness) => {
    from.on("update", ({ added, updated, removed }: Record<string, number[]>) => {
      const changed = [...(added ?? []), ...(updated ?? []), ...(removed ?? [])];
      applyAwarenessUpdate(to, encodeAwarenessUpdate(from, changed), "remote");
    });
  };
  relay(a, b);
  relay(b, a);
  return { a, b };
}

const maya = userActor({
  id: "user-maya",
  name: "Maya Lin",
  email: "maya@example.com",
  avatarAssetId: null,
});

describe("userActor", () => {
  it("names the user, falls back to the email local part and keeps a stable color", () => {
    expect(maya).toEqual({
      id: "user-maya",
      kind: "user",
      name: "Maya Lin",
      avatar: null,
      color: userActor({ ...maya, email: "", avatarAssetId: null }).color,
    });
    expect(
      userActor({ id: "u", name: " ", email: "u@example.com", avatarAssetId: "a1" }),
    ).toMatchObject({ name: "u", avatar: "a1" });
  });
});

describe("groupPeers", () => {
  it("counts tabs once, excludes self, and groups agent sessions by identity, never label", () => {
    const agent = { ...actor("s1", "test · maya", "agent"), agentId: "shared" };
    const other = actor("other", "Maya Lin");
    const peers = [
      maya,
      other,
      other,
      agent,
      { ...agent, id: "s2" },
      { ...agent, agentId: "different", id: "s3" },
      actor("other", agent.name, "agent"),
      actor("other", agent.name, "agent"),
    ].map((who, clientId) => ({ ...presenceOn(who, BOARD), clientId }));
    expect(
      groupPeers(peers, maya).map(({ peer, connections }) => [peer.actor.id, connections]),
    ).toEqual([
      ["other", 2],
      ["s1", 2],
      ["s3", 1],
      ["other", 2],
    ]);
  });

  it("prefers the latest live cursor over a newer idle connection, and preserves spotlight", () => {
    const cursor = { x: 1, y: 1 };
    const first = { ...presenceOn(maya, BOARD, { cursor }), clientId: 1, activity: 1 };
    const second = { ...first, clientId: 2, activity: 2 };
    const idle = { ...first, clientId: 3, activity: 3, cursor: null };
    expect(groupPeers([first, second, idle])).toEqual([{ peer: second, connections: 3 }]);
    expect(groupPeers([idle, second, first])[0]?.peer).toBe(second);
    expect(groupPeers([second, { ...first, spotlight: true }])[0]?.peer.clientId).toBe(1);
  });
});

describe("createPeerStore", () => {
  it("drops a client that stops sending awareness without a disconnect", () => {
    vi.useFakeTimers();
    const local = new Awareness(new Y.Doc());
    const remote = new Awareness(new Y.Doc());
    const store = createPeerStore(local);
    const off = store.subscribe(() => undefined);
    try {
      createPresencePublisher(remote, maya);
      applyAwarenessUpdate(local, encodeAwarenessUpdate(remote, [remote.clientID]), "remote");
      expect(store.getSnapshot()).toHaveLength(1);
      // lib0 captures Date.now at import, so age the received state before the next sweep.
      local.meta.get(remote.clientID)!.lastUpdated -= outdatedTimeout;
      vi.advanceTimersByTime(outdatedTimeout / 10);
      expect(store.getSnapshot()).toEqual([]);
    } finally {
      off();
      local.destroy();
      remote.destroy();
      vi.useRealTimers();
    }
  });

  it("lists the other client's presence and follows its changes", () => {
    const { a, b } = linkedPair();
    const store = createPeerStore(b);
    let notified = 0;
    const unsubscribe = store.subscribe(() => {
      notified += 1;
    });
    const publisher = createPresencePublisher(a, maya, { intervalMs: 0 });
    expect(store.getSnapshot()).toMatchObject([
      { clientId: a.clientID, actor: { name: "Maya Lin" } },
    ]);

    publisher.update({ boardId: BOARD as never, cursor: { x: 4, y: 2 } });
    expect(store.getSnapshot()[0]).toMatchObject({ boardId: BOARD, cursor: { x: 4, y: 2 } });
    expect(notified).toBeGreaterThan(0);

    publisher.destroy();
    expect(store.getSnapshot()).toEqual([]);
    unsubscribe();
  });

  it("ignores malformed presence and never lists this client", () => {
    const { a, b } = linkedPair();
    const store = createPeerStore(b);
    const unsubscribe = store.subscribe(() => undefined);
    createPresencePublisher(b, maya);
    a.setLocalStateField(PRESENCE_FIELD, { actor: { name: "Mallory" }, cursor: "here" });
    expect(store.getSnapshot()).toEqual([]);
    const snapshot = store.getSnapshot();
    expect(store.getSnapshot()).toBe(snapshot);
    unsubscribe();
  });
});

describe("nodeSelectionSource", () => {
  it("shares the board selection without an element and keeps the snapshot identity", () => {
    const selection = createSelectionStore();
    const source = nodeSelectionSource(selection);
    const empty = source.getSnapshot();
    expect(empty).toEqual({ nodeIds: [], vid: null });
    expect(source.getSnapshot()).toBe(empty);
    selection.set(["node00000001" as NodeId]);
    expect(source.getSnapshot()).toEqual({ nodeIds: ["node00000001"], vid: null });
  });
});
