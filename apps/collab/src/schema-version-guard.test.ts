import { createProjectDoc, CURRENT_SCHEMA_VERSION } from "@virta/schema";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { touchesSchemaVersion } from "./schema-version-guard";

const settings = {
  breakpoints: [{ id: "desktop", name: "Desktop", width: 1440 }],
  defaultBreakpointId: "desktop",
  visualEditor: { writeTailwind: false },
};

/** lib0 variable-length unsigned integer. */
function varUint(value: number): number[] {
  const bytes: number[] = [];
  let rest = value;
  while (rest > 0x7f) {
    bytes.push(0x80 | (rest & 0x7f));
    rest = Math.floor(rest / 128);
  }
  bytes.push(rest);
  return bytes;
}

/** The same integer with a redundant trailing byte: non-canonical, still decoded by lib0. */
function overlongVarUint(value: number): number[] {
  const bytes = varUint(value);
  bytes[bytes.length - 1] = (bytes.at(-1) ?? 0) | 0x80;
  bytes.push(0);
  return bytes;
}

/** A server document and a peer in sync with it. */
function pair(server: Y.Doc = createProjectDoc({ settings, libraryPrefix: "app" }, "system")) {
  const peer = new Y.Doc();
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(server));
  return { server, peer };
}

/** What the peer would send for `change`: the update it produces. */
function updateOf(peer: Y.Doc, change: (doc: Y.Doc) => void): Uint8Array {
  const before = Y.encodeStateVector(peer);
  change(peer);
  return Y.encodeStateAsUpdate(peer, before);
}

describe("touchesSchemaVersion", () => {
  it("flags a new value and a deletion of the key", () => {
    const { server, peer } = pair();
    expect(
      touchesSchemaVersion(
        server,
        updateOf(peer, (doc) => doc.getMap("meta").set("schemaVersion", 999)),
      ),
    ).toBe(true);
    const other = pair(server).peer;
    expect(
      touchesSchemaVersion(
        server,
        updateOf(other, (doc) => doc.getMap("meta").delete("schemaVersion")),
      ),
    ).toBe(true);
  });

  it("flags the first value of a document that has none", () => {
    const server = new Y.Doc();
    server.getMap("meta").set("name", "Legacy");
    const { peer } = pair(server);
    expect(
      touchesSchemaVersion(
        server,
        updateOf(peer, (doc) => doc.getMap("meta").set("schemaVersion", 1)),
      ),
    ).toBe(true);
  });

  it("flags a value anchored to an older version the server has overwritten since", () => {
    const { server, peer } = pair();
    server.getMap("meta").set("schemaVersion", CURRENT_SCHEMA_VERSION);
    expect(
      touchesSchemaVersion(
        server,
        updateOf(peer, (doc) => doc.getMap("meta").set("schemaVersion", 7)),
      ),
    ).toBe(true);
  });

  it("lets other edits through, including a full resync carrying old deletions", () => {
    const server = new Y.Doc();
    server.getMap("meta").set("schemaVersion", 1);
    server.getMap("meta").set("schemaVersion", CURRENT_SCHEMA_VERSION);
    const { peer } = pair(server);
    expect(
      touchesSchemaVersion(
        server,
        updateOf(peer, (doc) => doc.getMap("meta").set("name", "Site")),
      ),
    ).toBe(false);
    expect(
      touchesSchemaVersion(
        server,
        updateOf(peer, (doc) => doc.getMap("boards").set("b1", "x")),
      ),
    ).toBe(false);
    // Sync step 2 from the peer: its whole delete set, which includes the overwritten version.
    expect(
      touchesSchemaVersion(server, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(server))),
    ).toBe(false);
  });

  it("lets a replayed full update through when its only new items are unrelated edits", () => {
    const server = new Y.Doc();
    server.getMap("meta").set("schemaVersion", 1);
    server.getMap("meta").set("schemaVersion", CURRENT_SCHEMA_VERSION);
    const { peer } = pair(server);
    peer.getMap("boards").set("b1", "x");
    // The whole peer state, version items included (already integrated on the server).
    expect(touchesSchemaVersion(server, Y.encodeStateAsUpdate(peer))).toBe(false);
    peer.getMap("meta").set("schemaVersion", 9);
    expect(touchesSchemaVersion(server, Y.encodeStateAsUpdate(peer))).toBe(true);
  });

  it("is not fooled by non-canonical varints in a delete set or a struct group", () => {
    const { server } = pair();
    const current = server.getMap("meta")._map.get("schemaVersion");
    if (!current) throw new Error("fixture has no schema version");
    const { client, clock } = current.id;

    // Delete set only: deletes the current value, its client written with a redundant byte.
    const deletion = Uint8Array.from([
      0, // no struct groups
      1, // one client in the delete set
      ...overlongVarUint(client),
      1, // one range
      ...varUint(clock),
      ...varUint(current.length),
    ]);
    // Yjs accepts it: applied, the key would be gone.
    const victim = pair(server).peer;
    Y.applyUpdate(victim, deletion);
    expect(victim.getMap("meta").has("schemaVersion")).toBe(false);
    expect(touchesSchemaVersion(server, deletion)).toBe(true);

    // One struct of a new client, anchored to the current value, both client ids overlong.
    const value = new TextEncoder().encode("7");
    const write = Uint8Array.from([
      1, // one struct group
      1, // one struct
      ...overlongVarUint(4242),
      0, // first clock
      0x80 | 4, // origin present, string content
      ...overlongVarUint(client),
      ...varUint(clock + current.length - 1),
      ...varUint(value.length),
      ...value,
      0, // empty delete set
    ]);
    const other = pair(server).peer;
    Y.applyUpdate(other, write);
    expect(other.getMap("meta").get("schemaVersion")).toBe("7");
    expect(touchesSchemaVersion(server, write)).toBe(true);
  });
});
