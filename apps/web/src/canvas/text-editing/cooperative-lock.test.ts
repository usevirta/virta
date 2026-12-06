import { createPresencePublisher, type NodeId } from "@virta/schema";
import { describe, expect, it } from "vitest";
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";
import { createPeerStore } from "../../collab/presence";
import { actor } from "../../test/fake-presence";
import { beginTextEdit, textLockHolder } from "./cooperative-lock";

const STICKY = "sticky000001" as NodeId;
const OTHER = "sticky000002" as NodeId;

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

describe("cooperative text lock", () => {
  it("reports a node a peer is editing as locked to the local client until they stop", () => {
    const { a, b } = linkedPair();
    const maya = createPresencePublisher(a, actor("user-maya", "Maya Lin"), { intervalMs: 0 });
    const me = createPresencePublisher(b, actor("user-me", "Gabriele Rossi"), { intervalMs: 0 });
    // The stores stay current while subscribed, as the node renderers keep them.
    const mayaPeers = createPeerStore(a);
    const myPeers = createPeerStore(b);
    mayaPeers.subscribe(() => undefined);
    myPeers.subscribe(() => undefined);

    const mayaEdit = beginTextEdit(maya, mayaPeers.getSnapshot(), STICKY);
    expect(mayaEdit.ok).toBe(true);
    expect(maya.getState().editing).toEqual({ kind: "node", id: STICKY });

    expect(textLockHolder(myPeers.getSnapshot(), STICKY)).toMatchObject({
      clientId: a.clientID,
      actor: { name: "Maya Lin" },
    });
    expect(textLockHolder(myPeers.getSnapshot(), OTHER)).toBeNull();
    const refused = beginTextEdit(me, myPeers.getSnapshot(), STICKY);
    expect(refused).toMatchObject({ ok: false, holder: { clientId: a.clientID } });
    expect(me.getState().editing).toBeNull();
    // Another node stays free, and the peer sees this client's edit there.
    const mine = beginTextEdit(me, myPeers.getSnapshot(), OTHER);
    expect(mine.ok).toBe(true);
    expect(textLockHolder(mayaPeers.getSnapshot(), OTHER)?.clientId).toBe(b.clientID);

    if (mayaEdit.ok) mayaEdit.release();
    expect(textLockHolder(myPeers.getSnapshot(), STICKY)).toBeNull();
    expect(beginTextEdit(me, myPeers.getSnapshot(), STICKY).ok).toBe(true);
    // Releasing an edit that was replaced leaves the newer one published.
    if (mine.ok) mine.release();
    expect(me.getState().editing).toEqual({ kind: "node", id: STICKY });
  });

  it("still merges concurrent edits of the same Y.Text (the lock is only cooperative)", () => {
    const first = new Y.Doc();
    const second = new Y.Doc();
    const node = first.getMap("nodes").set(STICKY, new Y.Map<unknown>());
    node.set("text", new Y.Text("Ship it"));
    Y.applyUpdate(second, Y.encodeStateAsUpdate(first));

    const textOf = (doc: Y.Doc) =>
      (doc.getMap("nodes").get(STICKY) as Y.Map<unknown>).get("text") as Y.Text;
    // Both clients type at the same time, without seeing each other's edit.
    textOf(first).insert(0, "Please ");
    textOf(second).insert(7, " today");

    Y.applyUpdate(second, Y.encodeStateAsUpdate(first, Y.encodeStateVector(second)));
    Y.applyUpdate(first, Y.encodeStateAsUpdate(second, Y.encodeStateVector(first)));
    expect(textOf(first).toJSON()).toBe("Please Ship it today");
    expect(textOf(second).toJSON()).toBe("Please Ship it today");
  });
});
