import { createPresencePublisher, PRESENCE_FIELD, type NodeId } from "@virta/schema";
import { describe, expect, it } from "vitest";
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";
import { createSelectionStore } from "../canvas/selection/selection-store";
import { createPeerStore, nodeSelectionSource, userActor } from "./presence";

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

describe("createPeerStore", () => {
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
