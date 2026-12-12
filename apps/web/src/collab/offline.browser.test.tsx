import { documentName, projectDoc } from "@virta/schema";
import { moveNode } from "@virta/schema/ops";
import { BOARD, frame, projectWith } from "@virta/schema/ops/test-utils";
import { expect, it, vi } from "vitest";
import * as Y from "yjs";
import { FakeSocket, server, syncPayload } from "../test/collab-socket";

import { clearOffline, offlineStore } from "./offline";
import { createCollabConnection } from "./provider";

it("restores board movement after an offline reload and syncs it to the server and a peer", async () => {
  const id = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const address = documentName(id);
  const node = frame("frame0000001", { x: 1, y: 2 });
  const remote = projectWith([node]).doc;
  const position = (doc: Y.Doc) => projectDoc(doc).boards.at(BOARD)?.record("nodes")?.get(node.id);
  const peer = new Y.Doc();

  Y.applyUpdate(peer, Y.encodeStateAsUpdate(remote));
  remote.on("update", (update: Uint8Array) => Y.applyUpdate(peer, update));
  const open = () =>
    createCollabConnection("ws://collab.test", id, {
      userId,
      WebSocketPolyfill: FakeSocket as unknown as typeof WebSocket,
    });
  async function sync() {
    await vi.waitFor(() => expect(FakeSocket.last).not.toBeNull());
    const socket = FakeSocket.last!;
    socket.open();
    await vi.waitFor(() =>
      expect(socket.sent.some((frame) => syncPayload(frame)?.syncType === 0)).toBe(true),
    );
    socket.receive(server.authenticated(address));
    socket.receive(server.syncStep2(address, Y.encodeStateAsUpdate(remote)));
    socket.receive(server.syncStep1(address, Y.encodeStateVector(remote)));
    for (const frame of socket.sent) {
      const payload = syncPayload(frame);
      if (payload?.syncType === 1) Y.applyUpdate(remote, payload.update);
    }
    socket.receive(server.syncStatus(address, true));
    socket.receive(server.persistence(address, true, true));
    return socket;
  }
  const first = open();
  const socket = await sync();
  socket.drop();
  expect(first.getSnapshot().status).toBe("offline");
  expect(moveNode(projectDoc(first.doc), BOARD, node.id, { x: 40, y: 20 })).toBe(true);
  first.destroy();
  FakeSocket.last = null;
  const second = open();
  await vi.waitFor(() => expect(second.getSnapshot().openable).toBe(true));
  expect(position(second.doc)).toMatchObject({ x: 40, y: 20 });
  expect(position(remote)).toMatchObject({ x: 1, y: 2 });
  await sync();
  expect(position(remote)).toMatchObject({ x: 40, y: 20 });
  expect(position(peer)).toMatchObject({ x: 40, y: 20 });
  second.destroy();
  await clearOffline(userId);
  expect(await offlineStore(userId, id, vi.fn()).load(id)).toBeUndefined();
});

it("isolates pending page edits from other tabs, users and clean page refreshes", async () => {
  const user = crypto.randomUUID();
  const root = crypto.randomUUID();
  const page = crypto.randomUUID();
  const failed = vi.fn();
  const cache = offlineStore(user, root, failed);
  const local = new Y.Doc();
  const base = Y.encodeSnapshot(Y.snapshot(local));
  local.getText("html").insert(0, "mine");
  cache.save(page, { base, update: Y.encodeStateAsUpdate(local), readOnly: false });
  const other = offlineStore(user, root, failed);
  other.save(page, { update: Y.encodeStateAsUpdate(new Y.Doc()), readOnly: true });
  expect(await other.pending()).toEqual([page]);
  const restored = await other.load(page);
  expect(restored?.base).toEqual(base);
  const mine = new Y.Doc();
  Y.applyUpdate(mine, restored!.update);
  expect(mine.getText("html").toJSON()).toBe("mine");
  expect(await offlineStore("other", root, failed).load(page)).toBeUndefined();
  expect(await offlineStore(user, "other", failed).load(page)).toBeUndefined();
  cache.save(page, { update: Y.encodeStateAsUpdate(local), readOnly: false });
  expect(await other.pending()).toHaveLength(0);
  expect(failed).not.toHaveBeenCalled();
  await clearOffline(user);
});
