import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { CURRENT_SCHEMA_VERSION, documentName } from "@virta/schema";
import { loadDocState, type Db } from "@virta/schema/db";
import { expect, it, vi } from "vitest";
import * as Y from "yjs";
import { libraryCopySync } from "./library-copy-sync";
import type { afterLoadDocumentPayload, onLoadDocumentPayload } from "@hocuspocus/server";
import type * as Database from "@virta/schema/db";

vi.mock("@virta/schema/db", async (importOriginal) => ({
  ...(await importOriginal<typeof Database>()),
  loadDocState: vi.fn(),
}));

it("merges a committed copy into a loading holder without dropping a concurrent local edit", async () => {
  const id = randomUUID();
  const client = Object.assign(new EventEmitter(), { query: vi.fn(), release: vi.fn() });
  const db = { $client: { connect: () => Promise.resolve(client) } } as unknown as Db;
  const relay = await libraryCopySync(db);
  const local = Object.assign(new Y.Doc(), { broadcastStateless: vi.fn() });
  const persisted = new Y.Doc();
  persisted.getMap("masters").set("copied", "local-card");
  vi.mocked(loadDocState).mockResolvedValue({
    kind: "project",
    schemaVersion: CURRENT_SCHEMA_VERSION,
    checkpoint: null,
    checkpointUptoUpdateId: 0n,
    lastUpdateId: 1n,
    updates: [Y.encodeStateAsUpdate(persisted)],
  });
  const payload = { document: local, documentName: documentName(id) };
  await relay.extension.onLoadDocument?.(payload as unknown as onLoadDocumentPayload);
  local.getMap("masters").set("mine", "app-card");
  client.emit("notification", { payload: id });
  expect(loadDocState).not.toHaveBeenCalled();
  await relay.extension.afterLoadDocument?.(payload as unknown as afterLoadDocumentPayload);
  expect(local.getMap("masters").toJSON()).toEqual({ mine: "app-card", copied: "local-card" });
  expect(local.broadcastStateless).toHaveBeenCalledWith(
    JSON.stringify({ type: "project_event", event: { type: "resync" } }),
  );
  relay.stop();
  expect(client.release).toHaveBeenCalledOnce();
});
