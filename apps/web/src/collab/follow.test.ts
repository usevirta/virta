import { createPresencePublisher, type BoardId } from "@virta/schema";
import { describe, expect, it } from "vitest";
import { applyAwarenessUpdate, Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import * as Y from "yjs";
import { createCameraStore } from "../canvas/camera";
import { visibleBoardRect } from "../canvas/coords";
import { actor, playPeer, presenceOn } from "../test/fake-presence";
import { createFollowController, followCamera } from "./follow";
import { createPeerStore } from "./presence";

const BOARD = "board0000001" as BoardId;
const OTHER_BOARD = "board0000002" as BoardId;
const SIZE = { width: 1000, height: 500 };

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

/** A client with a camera, a presence and a follow controller on its awareness. */
function client(awareness: Awareness, name: string) {
  const camera = createCameraStore();
  camera.setViewport(SIZE);
  const publisher = createPresencePublisher(awareness, actor(`user-${name}`, name), {
    intervalMs: 0,
  });
  const boards: BoardId[] = [];
  const follow = createFollowController({
    camera,
    peers: createPeerStore(awareness),
    publisher,
    onBoard: (boardId) => boards.push(boardId),
  });
  const unsubscribe = follow.subscribe(() => undefined);
  return { camera, publisher, follow, boards, unsubscribe };
}

describe("followCamera", () => {
  it("shows exactly the followed viewport when the aspect ratios match", () => {
    const viewport = { x: 100, y: 100, w: 500, h: 250 };
    const camera = followCamera(viewport, SIZE);
    expect(camera).toEqual({ x: -200, y: -200, zoom: 2 });
    expect(visibleBoardRect(camera, SIZE)).toEqual(viewport);
  });

  it("keeps the whole viewport visible and centered when the shapes differ", () => {
    const viewport = { x: 0, y: 0, w: 400, h: 400 };
    const camera = followCamera(viewport, SIZE);
    const visible = visibleBoardRect(camera, SIZE);
    expect(camera.zoom).toBe(1.25);
    expect(visible.x + visible.w / 2).toBeCloseTo(200);
    expect(visible.y + visible.h / 2).toBeCloseTo(200);
    expect(visible.h).toBeCloseTo(400);
    expect(visible.w).toBeGreaterThan(400);
  });
});

describe("createFollowController", () => {
  it("tracks the most recently moving connection and falls back when it leaves", () => {
    const awareness = new Awareness(new Y.Doc());
    const me = client(awareness, "Me");
    const first = playPeer(awareness);
    const second = playPeer(awareness);
    const agent = { ...actor("session-a", "test · maya", "agent"), agentId: "shared" };
    const a = presenceOn(agent, BOARD, { cursor: { x: 3, y: 4 } });
    const b = presenceOn({ ...agent, id: "session-b" }, OTHER_BOARD, { cursor: { x: 5, y: 4 } });
    first.set(a);
    second.set(b);
    me.follow.follow(first.clientId);
    const followed = () => me.follow.getSnapshot().following?.clientId;
    expect(followed()).toBe(second.clientId);
    first.set({ ...a, cursor: { x: 7, y: 4 } });
    second.set(b);
    expect(followed()).toBe(first.clientId);
    first.leave();
    expect(followed()).toBe(second.clientId);
    expect(me.boards).toEqual([OTHER_BOARD, BOARD, OTHER_BOARD]);
    second.leave();
    expect(followed()).toBeUndefined();
    me.unsubscribe();
    awareness.destroy();
  });

  it("fits the followed viewport, mirrors its moves and stops when the user pans", () => {
    const { a, b } = linkedPair();
    const maya = client(a, "Maya");
    const me = client(b, "Gabriele");
    maya.publisher.update({ boardId: OTHER_BOARD, viewport: { x: 100, y: 100, w: 500, h: 250 } });

    me.follow.follow(a.clientID);
    expect(me.follow.getSnapshot().following).toMatchObject({
      clientId: a.clientID,
      reason: "avatar",
      actor: { name: "Maya" },
    });
    expect(me.boards).toEqual([OTHER_BOARD]);
    expect(visibleBoardRect(me.camera.getSnapshot(), SIZE)).toEqual({
      x: 100,
      y: 100,
      w: 500,
      h: 250,
    });

    maya.publisher.update({ viewport: { x: 0, y: 0, w: 1000, h: 500 } });
    expect(me.camera.getSnapshot()).toEqual({ x: 0, y: 0, zoom: 1 });

    // A new canvas size fits the same viewport again and keeps following.
    me.camera.setViewport({ width: 2000, height: 1000 });
    expect(me.camera.getSnapshot()).toEqual({ x: 0, y: 0, zoom: 2 });
    expect(me.follow.getSnapshot().following).not.toBeNull();

    me.camera.panBy(40, 0);
    expect(me.follow.getSnapshot().following).toBeNull();
    maya.publisher.update({ viewport: { x: 300, y: 300, w: 1000, h: 500 } });
    expect(me.camera.getSnapshot()).toEqual({ x: 40, y: 0, zoom: 2 });
  });

  it("stops when the followed actor leaves", () => {
    const { a, b } = linkedPair();
    const maya = client(a, "Maya");
    const me = client(b, "Gabriele");
    maya.publisher.update({ boardId: BOARD, viewport: { x: 0, y: 0, w: 10, h: 5 } });
    me.follow.follow(a.clientID);
    maya.publisher.destroy();
    expect(me.follow.getSnapshot().following).toBeNull();
  });
});

describe("spotlight", () => {
  it("makes the other client follow the presenter until it stops or leaves", () => {
    const { a, b } = linkedPair();
    const maya = client(a, "Maya");
    const me = client(b, "Gabriele");
    maya.publisher.update({ boardId: OTHER_BOARD, viewport: { x: 100, y: 100, w: 500, h: 250 } });
    expect(me.follow.getSnapshot().following).toBeNull();

    maya.follow.spotlight(true);
    expect(maya.follow.getSnapshot()).toEqual({ following: null, spotlighting: true });
    expect(me.follow.getSnapshot().following).toMatchObject({
      clientId: a.clientID,
      reason: "spotlight",
    });
    expect(me.boards).toEqual([OTHER_BOARD]);
    expect(visibleBoardRect(me.camera.getSnapshot(), SIZE)).toEqual({
      x: 100,
      y: 100,
      w: 500,
      h: 250,
    });

    // Leaving the spotlight (Stop or moving the view) is not undone by the presenter's next move.
    me.follow.stop();
    maya.publisher.update({ viewport: { x: 0, y: 0, w: 1000, h: 500 } });
    expect(me.follow.getSnapshot().following).toBeNull();

    // A new spotlight asks again.
    maya.follow.spotlight(false);
    maya.follow.spotlight(true);
    expect(me.follow.getSnapshot().following).toMatchObject({ reason: "spotlight" });
    expect(me.camera.getSnapshot()).toEqual({ x: 0, y: 0, zoom: 1 });

    maya.follow.spotlight(false);
    expect(me.follow.getSnapshot().following).toBeNull();
  });

  it("does not pull a presenter into another spotlight and ends with the last subscriber", () => {
    const { a, b } = linkedPair();
    const maya = client(a, "Maya");
    const me = client(b, "Gabriele");
    maya.publisher.update({ boardId: BOARD, viewport: { x: 0, y: 0, w: 10, h: 5 } });
    me.follow.spotlight(true);
    maya.follow.spotlight(true);
    expect(me.follow.getSnapshot().following).toBeNull();
    expect(maya.follow.getSnapshot().following).toBeNull();

    maya.unsubscribe();
    expect(maya.publisher.getState().spotlight).toBe(false);
  });
});
