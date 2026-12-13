import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { documentName } from "@virta/schema";
import { loadDocState } from "@virta/schema/db";
import { restoreKeys } from "@virta/schema/db/restore-request";
import { expect, it, vi } from "vitest";
import * as Y from "yjs";
import { startRestoreResponder } from "./restore";
import type { Redis } from "ioredis";

vi.mock(import("@virta/schema/db"), async (original) => ({
  ...(await original()),
  loadDocState: vi.fn(),
}));

it("coalesces repeated restore messages and catches up a loading source on reconnect", async () => {
  const keys = restoreKeys("test:");
  const job = {
    projectId: randomUUID(),
    versionId: randomUUID(),
    userId: randomUUID(),
    requestId: randomUUID(),
  };
  const rootId = randomUUID(),
    pageId = randomUUID();
  const root = new Y.Doc(),
    page = new Y.Doc();
  const source = new Y.Doc();
  source.getText("html").insert(0, "Restored");
  const checkpoint = new Y.Doc();
  checkpoint.getMap("boards").set("title", "Review");
  vi.mocked(loadDocState).mockImplementation((_, id) =>
    Promise.resolve({
      kind: id === rootId ? "project" : "page",
      schemaVersion: 1,
      checkpoint: Y.encodeStateAsUpdate(id === rootId ? checkpoint : source),
      checkpointUptoUpdateId: 1n,
      updates: [],
      lastUpdateId: 1n,
    }),
  );
  const subscriber = Object.assign(new EventEmitter(), {
    subscribe: vi.fn().mockResolvedValue(2),
    unsubscribe: vi.fn().mockResolvedValue(0),
  });
  const mget = vi.fn().mockResolvedValue([JSON.stringify(job), JSON.stringify(job)]);
  const stop = await startRestoreResponder(
    { mget } as unknown as Redis,
    subscriber as unknown as Redis,
    "test:",
    "second",
    {
      server: {
        documents: new Map([[documentName(rootId), root]]),
        loadingDocuments: new Map([[documentName(pageId), Promise.resolve(page)]]),
      },
    } as unknown as Parameters<typeof startRestoreResponder>[4],
  );
  try {
    const raw = JSON.stringify({ ...job, changed: [rootId] });
    subscriber.emit("message", keys.committed, raw);
    subscriber.emit("message", keys.committed, raw);
    await vi.waitFor(() => expect(root.getMap("boards").get("title")).toBe("Review"));
    expect(loadDocState).toHaveBeenCalledTimes(1);
    subscriber.emit("ready");
    await vi.waitFor(() => expect(page.getText("html").toJSON()).toBe("Restored"));
    expect(mget).toHaveBeenCalledWith(keys.latest(rootId), keys.latest(pageId));
    expect(loadDocState).toHaveBeenCalledTimes(2);
  } finally {
    await stop();
    for (const doc of [root, page, source, checkpoint]) doc.destroy();
  }
  expect(subscriber.listenerCount("ready")).toBe(0);
  expect(subscriber.listenerCount("message")).toBe(0);
});
