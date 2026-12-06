import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { MAX_SYNC_FRAME_BYTES, splitSyncMessage, splitUpdate } from "./sync-frames";

/** A server document, and a client that went offline from the same state and kept editing. */
function offlineEdits(): { server: Y.Doc; client: Y.Doc } {
  const server = new Y.Doc();
  server.getText("body").insert(0, "shared start ");
  server.getMap("meta").set("title", "draft");
  server.getArray<string>("list").push(["a", "b", "c"]);
  const client = new Y.Doc();
  Y.applyUpdate(client, Y.encodeStateAsUpdate(server));

  const body = client.getText("body");
  // One large paste (a single item), with surrogate pairs all along it.
  body.insert(body.length, "lorem ipsum 😀 dolor ".repeat(8000));
  // Many small edits, deletions inside the paste and of server content.
  for (let index = 0; index < 2000; index += 1)
    body.insert((index * 37) % body.length, `e${index}`);
  for (let index = 0; index < 500; index += 1) body.delete((index * 53) % (body.length - 2), 2);
  client.getMap("meta").set("title", "final");
  const nested = new Y.Map<unknown>();
  client.getMap("meta").set("nested", nested);
  nested.set(
    "values",
    Array.from({ length: 5000 }, (_, index) => index),
  );
  client.getArray<string>("list").delete(0, 2);
  client.getArray<string>("list").push(Array.from({ length: 3000 }, (_, index) => `item ${index}`));
  return { server, client };
}

const contentOf = (doc: Y.Doc) => ({
  body: doc.getText("body").toJSON(),
  meta: doc.getMap("meta").toJSON(),
  list: doc.getArray("list").toJSON(),
});

describe("splitUpdate", () => {
  it("rebuilds an offline diff larger than a frame from parts within the limit", () => {
    const { server, client } = offlineEdits();
    const diff = Y.encodeStateAsUpdate(client, Y.encodeStateVector(server));
    expect(diff.byteLength).toBeGreaterThan(MAX_SYNC_FRAME_BYTES * 4);

    const parts = splitUpdate(diff, MAX_SYNC_FRAME_BYTES);
    expect(parts.length).toBeGreaterThan(4);
    for (const part of parts) expect(part.byteLength).toBeLessThanOrEqual(MAX_SYNC_FRAME_BYTES);

    for (const part of parts) Y.applyUpdate(server, part);
    expect(contentOf(server)).toEqual(contentOf(client));
    expect(Y.encodeStateVector(server)).toEqual(Y.encodeStateVector(client));
    expect(
      Y.equalDeleteSets(
        Y.createDeleteSetFromStructStore(server.store),
        Y.createDeleteSetFromStructStore(client.store),
      ),
    ).toBe(true);
    // Nothing waits for a missing dependency on the server.
    expect(server.store.pendingStructs).toBeNull();
    expect(server.store.pendingDs).toBeNull();
  });

  it("splits a large delete set into updates within the limit", () => {
    const server = new Y.Doc();
    const entries = server.getMap<number>("entries");
    server.transact(() => {
      for (let index = 0; index < 40_000; index += 1) entries.set(`k${index}`, index);
    });
    const client = new Y.Doc();
    Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
    // Every other entry deleted: one delete range each.
    client.transact(() => {
      for (let index = 0; index < 40_000; index += 2) client.getMap("entries").delete(`k${index}`);
    });

    const diff = Y.encodeStateAsUpdate(client, Y.encodeStateVector(server));
    expect(diff.byteLength).toBeGreaterThan(MAX_SYNC_FRAME_BYTES);
    const parts = splitUpdate(diff, MAX_SYNC_FRAME_BYTES);
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.byteLength).toBeLessThanOrEqual(MAX_SYNC_FRAME_BYTES);
    for (const part of parts) Y.applyUpdate(server, part);
    expect(server.getMap("entries").toJSON()).toEqual(client.getMap("entries").toJSON());
  });

  it("returns an update within the limit as is", () => {
    const doc = new Y.Doc();
    doc.getText("body").insert(0, "small");
    const update = Y.encodeStateAsUpdate(doc);
    expect(splitUpdate(update, MAX_SYNC_FRAME_BYTES)).toEqual([update]);
  });

  it("keeps a single value larger than the limit whole", () => {
    const doc = new Y.Doc();
    doc.getMap("files").set("blob", new Uint8Array(MAX_SYNC_FRAME_BYTES * 2));
    const parts = splitUpdate(Y.encodeStateAsUpdate(doc), MAX_SYNC_FRAME_BYTES);
    expect(parts).toHaveLength(1);
    const copy = new Y.Doc();
    Y.applyUpdate(copy, parts[0] ?? new Uint8Array());
    expect(copy.getMap("files").get("blob")).toEqual(new Uint8Array(MAX_SYNC_FRAME_BYTES * 2));
  });
});

/** A Hocuspocus sync message: address, message type, sync type, update. */
function syncMessage(address: string, syncType: number, update: Uint8Array): Uint8Array {
  const varUint = (value: number) => {
    const out: number[] = [];
    let rest = value;
    while (rest > 0x7f) {
      out.push((rest % 0x80) | 0x80);
      rest = Math.floor(rest / 0x80);
    }
    out.push(rest);
    return out;
  };
  const name = new TextEncoder().encode(address);
  return Uint8Array.from([
    ...varUint(name.byteLength),
    ...name,
    0,
    syncType,
    ...varUint(update.byteLength),
    ...update,
  ]);
}

describe("splitSyncMessage", () => {
  it("sends a sync step 2 larger than a frame as several of the same type", () => {
    const { server, client } = offlineEdits();
    const diff = Y.encodeStateAsUpdate(client, Y.encodeStateVector(server));
    const address = "doc:7c1d2a52-6a0e-4c0b-9d5c-2f6f7b1c9e11";
    const split = splitSyncMessage(syncMessage(address, 1, diff), MAX_SYNC_FRAME_BYTES);
    expect(split?.address).toBe(address);
    const frames = split?.frames ?? [];
    expect(frames.length).toBeGreaterThan(1);
    for (const frame of frames) {
      expect(frame.byteLength).toBeLessThanOrEqual(MAX_SYNC_FRAME_BYTES);
      const prefix = syncMessage(address, 1, new Uint8Array()).subarray(0, -1);
      expect(frame.subarray(0, prefix.byteLength)).toEqual(prefix);
      // Varint length of the update, then the update itself.
      let offset = prefix.byteLength;
      let length = 0;
      let scale = 1;
      for (;;) {
        const byte = frame[offset] ?? 0;
        offset += 1;
        length += (byte & 0x7f) * scale;
        if (byte < 0x80) break;
        scale *= 0x80;
      }
      expect(frame.byteLength - offset).toBe(length);
      Y.applyUpdate(server, frame.subarray(offset));
    }
    expect(contentOf(server)).toEqual(contentOf(client));
  });

  it("leaves other messages and messages within the limit alone", () => {
    const update = new Uint8Array(MAX_SYNC_FRAME_BYTES * 2);
    // Sync step 1 (a state vector), whatever its size.
    expect(splitSyncMessage(syncMessage("doc", 0, update), MAX_SYNC_FRAME_BYTES)).toBeNull();
    expect(
      splitSyncMessage(syncMessage("doc", 2, new Uint8Array(10)), MAX_SYNC_FRAME_BYTES),
    ).toBeNull();
    expect(splitSyncMessage(Uint8Array.from([1, 2, 3]), MAX_SYNC_FRAME_BYTES)).toBeNull();
  });
});
