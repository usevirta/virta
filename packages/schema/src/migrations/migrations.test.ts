import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { ids, nodeFixtures, pageFixture, projectFixture } from "../doc/fixtures";
import { BoardId, ComponentId, NodeId, PageId, SnapshotId } from "../doc/ids";
import { ConnectorNode, SectionNode } from "../doc/nodes";
import { addNode, addPage, Page } from "../index";
import { reorderNode } from "../ops/node-ops";
import { BOARD, emptyProject } from "../ops/node-test-utils";
import { readZOrder } from "../ops/z-order";
import { transactionOrigin, type DocOrigin } from "../ydoc/accessors";
import {
  addComponentItem,
  addComponentPreviewSnapshot,
  readComponent,
  updateComponentItem,
} from "../ydoc/component-ops";
import { createProjectDoc, projectDoc, projectDocToJSON } from "../ydoc/project-doc";
import {
  canOpen,
  CURRENT_SCHEMA_VERSION,
  followLegacyComponentItems,
  followLegacyNodeText,
  followLegacyPageMeta,
  followLegacyZOrder,
  getSchemaVersion,
  migrateDoc,
  UnsupportedSchemaVersionError,
} from "./index";

function versionZeroDoc(): Y.Doc {
  const doc = new Y.Doc();
  doc.getMap("meta");
  return doc;
}

describe("schema migrations", () => {
  it("migrates a version 0 document to the current version and validates", () => {
    const doc = versionZeroDoc();
    expect(getSchemaVersion(doc)).toBe(0);
    migrateDoc(doc);
    expect(getSchemaVersion(doc)).toBe(CURRENT_SCHEMA_VERSION);
    expect(projectDocToJSON(doc).meta.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
  });

  it("version 8 preserves legacy actions and gives repair targets shared identities", () => {
    const doc = versionZeroDoc();
    const actions = new Y.Array();
    const stored = [
      {
        t: "wait",
        for: { target: { vid: "abcd1234", fallback: { text: "Cart" } }, state: "visible" },
      },
      { t: "future", target: "literal" },
    ];
    actions.push(stored);
    doc.getMap("snapshots").set("cart", new Y.Map([["actions", actions]]));
    doc.getMap("meta").set("schemaVersion", 10);
    migrateDoc(doc);
    expect(actions.toJSON()).toEqual(stored);
    const action = actions.get(0) as Y.Map<unknown>;
    const condition = action.get("for") as Y.Map<unknown>;
    expect(condition.get("target")).toBeInstanceOf(Y.Map);
    doc.getMap("meta").set("schemaVersion", 10);
    migrateDoc(doc);
    expect(actions.get(0)).toBe(action);
  });

  it("migrates a completely empty document", () => {
    const doc = new Y.Doc();
    migrateDoc(doc);
    expect(() => projectDocToJSON(doc)).not.toThrow();
  });

  it("keeps existing content of an unversioned document", () => {
    const doc = versionZeroDoc();
    doc.getMap("library").set("prefix", "kept");
    migrateDoc(doc);
    expect(projectDoc(doc).library.get("prefix")).toBe("kept");
  });

  it("runs in one transaction with origin migration", () => {
    const doc = versionZeroDoc();
    const origins: (DocOrigin | undefined)[] = [];
    doc.on("afterTransaction", (tx: Y.Transaction) => origins.push(transactionOrigin(tx)));
    migrateDoc(doc);
    expect(origins).toEqual(["migration"]);
  });

  it("is idempotent", () => {
    const doc = versionZeroDoc();
    migrateDoc(doc);
    const first = projectDocToJSON(doc);
    let transactions = 0;
    doc.on("afterTransaction", () => transactions++);
    migrateDoc(doc);
    expect(transactions).toBe(0);
    expect(projectDocToJSON(doc)).toEqual(first);
  });

  it("does not change a document created at the current version", () => {
    const doc = createProjectDoc(
      { settings: projectFixture.meta.settings, libraryPrefix: "v" },
      "system",
    );
    const before = projectDocToJSON(doc);
    migrateDoc(doc);
    expect(projectDocToJSON(doc)).toEqual(before);
  });

  it("version 2 turns token modes and effects into shared maps, keeping their content", () => {
    const doc = versionZeroDoc();
    migrateDoc(doc);
    doc.getMap("meta").set("schemaVersion", 1);
    const tokens = doc.getMap("tokens");
    const collection = new Y.Map<unknown>([
      ["id", "collection01"],
      ["name", "Theme"],
      ["defaultModeId", "modelight001"],
      ["variables", new Y.Map()],
    ]);
    const modes = new Y.Array<unknown>();
    modes.push([
      { id: "modelight001", name: "Light" },
      { id: "modedark0001", name: "Dark" },
    ]);
    collection.set("modes", modes);
    (tokens.get("collections") as Y.Map<unknown>).set("collection01", collection);
    const shadow = { type: "drop-shadow", x: 0, y: 1, blur: 2, spread: 0, color: "#000" };
    (tokens.get("effectStyles") as Y.Map<unknown>).set(
      "effectstyle1",
      new Y.Map<unknown>([
        ["id", "effectstyle1"],
        ["name", "Shadow"],
        ["effects", [shadow]],
      ]),
    );
    const before = projectDocToJSON(doc).tokens;

    migrateDoc(doc);
    expect(getSchemaVersion(doc)).toBe(CURRENT_SCHEMA_VERSION);
    expect(projectDocToJSON(doc).tokens).toEqual(before);
    const project = projectDoc(doc);
    const migratedModes = project.tokens.record("collections")?.at("collection01" as never);
    expect(migratedModes?.objects("modes")?.at(1)?.get("name")).toBe("Dark");
    const effects = project.tokens
      .record("effectStyles")
      ?.at("effectstyle1" as never)
      ?.objects("effects");
    expect(effects?.y.get(0)).toBeInstanceOf(Y.Map);
    expect(effects?.get(0)).toEqual(shadow);
  });

  it("version 2 converts plain entries of a mixed list in place and keeps shared maps", () => {
    const doc = versionZeroDoc();
    migrateDoc(doc);
    const collection = new Y.Map<unknown>([
      ["id", "collection01"],
      ["name", "Theme"],
      ["defaultModeId", "modelight001"],
      ["variables", new Y.Map()],
    ]);
    const modes = new Y.Array<unknown>();
    const shared = new Y.Map<unknown>([
      ["id", "modedark0001"],
      ["name", "Dark"],
    ]);
    modes.push([
      { id: "modelight001", name: "Light" },
      shared,
      { id: "modedim00001", name: "Dim" },
    ]);
    collection.set("modes", modes);
    (doc.getMap("tokens").get("collections") as Y.Map<unknown>).set("collection01", collection);
    const expected = [
      { id: "modelight001", name: "Light" },
      { id: "modedark0001", name: "Dark" },
      { id: "modedim00001", name: "Dim" },
    ];

    for (let run = 0; run < 2; run += 1) {
      doc.getMap("meta").set("schemaVersion", 1);
      migrateDoc(doc);
      expect(modes.toJSON()).toEqual(expected);
      expect(modes.toArray().every((item) => item instanceof Y.Map)).toBe(true);
      expect(modes.get(1)).toBe(shared);
    }
    const converted = modes.get(0);
    doc.getMap("meta").set("schemaVersion", 1);
    let transactionsWithChanges = 0;
    doc.on("afterTransaction", (tx: Y.Transaction) => {
      if (tx.changed.size > 0 && tx.changed.has(modes)) transactionsWithChanges += 1;
    });
    migrateDoc(doc);
    expect(transactionsWithChanges).toBe(0);
    expect(modes.get(0)).toBe(converted);
    expect(projectDocToJSON(doc).tokens.collections["collection01" as never]?.modes).toEqual(
      expected,
    );
  });

  it("version 3 turns breakpoints into shared maps in place, keeping shared ones, idempotently", () => {
    const doc = versionZeroDoc();
    migrateDoc(doc);
    const settings = doc.getMap("meta").get("settings") as Y.Map<unknown>;
    const breakpoints = new Y.Array<unknown>();
    const shared = new Y.Map<unknown>([
      ["id", "tablet"],
      ["name", "Tablet"],
      ["width", 768],
    ]);
    breakpoints.push([
      { id: "desktop", name: "Desktop", width: 1280 },
      shared,
      { id: "mobile", name: "Mobile", width: 390, height: 844 },
    ]);
    settings.set("breakpoints", breakpoints);
    const expected = [
      { id: "desktop", name: "Desktop", width: 1280 },
      { id: "tablet", name: "Tablet", width: 768 },
      { id: "mobile", name: "Mobile", width: 390, height: 844 },
    ];
    doc.getMap("meta").set("schemaVersion", 2);
    const before = projectDocToJSON(doc).meta.settings;

    migrateDoc(doc);
    expect(getSchemaVersion(doc)).toBe(CURRENT_SCHEMA_VERSION);
    expect(projectDocToJSON(doc).meta.settings).toEqual(before);
    expect(breakpoints.toJSON()).toEqual(expected);
    expect(breakpoints.toArray().every((item) => item instanceof Y.Map)).toBe(true);
    expect(breakpoints.get(1)).toBe(shared);
    expect(
      projectDoc(doc).meta.object("settings")?.objects("breakpoints")?.at(2)?.get("height"),
    ).toBe(844);

    const converted = breakpoints.get(0);
    doc.getMap("meta").set("schemaVersion", 2);
    let changedBreakpoints = 0;
    settings.observeDeep(() => {
      changedBreakpoints += 1;
    });
    migrateDoc(doc);
    expect(changedBreakpoints).toBe(0);
    expect(breakpoints.get(0)).toBe(converted);
    expect(breakpoints.toJSON()).toEqual(expected);
  });

  it("version 3 converts a breakpoint list stored as a plain array", () => {
    const doc = versionZeroDoc();
    migrateDoc(doc);
    const settings = doc.getMap("meta").get("settings") as Y.Map<unknown>;
    settings.set("breakpoints", [{ id: "desktop", name: "Desktop", width: 1280 }]);
    doc.getMap("meta").set("schemaVersion", 2);
    migrateDoc(doc);
    const stored = settings.get("breakpoints");
    expect(stored).toBeInstanceOf(Y.Array);
    expect((stored as Y.Array<unknown>).get(0)).toBeInstanceOf(Y.Map);
    expect(projectDocToJSON(doc).meta.settings.breakpoints).toEqual([
      { id: "desktop", name: "Desktop", width: 1280 },
    ]);
  });

  /** A version 3 board: nodes as shared maps without keys, and the old `zOrder` list. */
  function versionThreeBoard(doc: Y.Doc, nodeIds: string[], zOrder: string[]) {
    const nodes = new Y.Map<unknown>();
    for (const id of nodeIds) {
      nodes.set(
        id,
        new Y.Map<unknown>([
          ["id", id],
          ["type", "group"],
          ["x", 0],
          ["y", 0],
          ["w", 10],
          ["h", 10],
          ["rotation", 0],
          ["locked", false],
        ]),
      );
    }
    const board = new Y.Map<unknown>([
      ["id", "board0000001"],
      ["name", "Board 1"],
      ["order", 0],
      ["nodes", nodes],
      ["zOrder", Y.Array.from(zOrder)],
      ["flows", new Y.Map()],
      ["startingPoints", new Y.Map()],
    ]);
    doc.getMap("boards").set("board0000001", board);
    doc.getMap("meta").set("schemaVersion", 3);
    return { board, nodes };
  }

  const zOf = (nodes: Y.Map<unknown>) =>
    Object.fromEntries(
      [...nodes.entries()].map(([id, node]) => [id, (node as Y.Map<unknown>).get("z")]),
    );

  it("version 4 turns the zOrder list into keys on the nodes, dropping duplicates and dangling ids", () => {
    const doc = versionZeroDoc();
    migrateDoc(doc);
    const { board, nodes } = versionThreeBoard(
      doc,
      ["group000000a", "group000000b", "group000000c", "group000000d", "group000000e"],
      // Duplicates left by concurrent moves, a deleted node, and two live nodes not listed.
      [
        "group000000c",
        "group000000a",
        "gone00000001",
        "group000000c",
        "group000000b",
        "group000000a",
      ],
    );

    migrateDoc(doc);
    expect(getSchemaVersion(doc)).toBe(CURRENT_SCHEMA_VERSION);
    // Kept for late writes of version 3 peers (followLegacyZOrder), never read for the order.
    expect(board.has("zOrder")).toBe(true);
    expect(zOf(nodes)).toEqual({
      group000000c: "V0V",
      group000000a: "V1V",
      group000000b: "V2V",
      group000000d: "V3V",
      group000000e: "V4V",
    });
    const json = projectDocToJSON(doc);
    expect(json.boards[BoardId.parse("board0000001")]).not.toHaveProperty("zOrder");
    expect(readZOrder(projectDoc(doc), BoardId.parse("board0000001"))).toEqual([
      "group000000c",
      "group000000a",
      "group000000b",
      "group000000d",
      "group000000e",
    ]);
  });

  it("version 4 is idempotent and keys nodes a version 3 peer adds afterwards", () => {
    const doc = versionZeroDoc();
    migrateDoc(doc);
    const { nodes } = versionThreeBoard(doc, ["group000000a", "group000000b"], ["group000000b"]);
    migrateDoc(doc);
    const keys = zOf(nodes);
    expect(keys).toEqual({ group000000b: "V0V", group000000a: "V1V" });

    doc.getMap("meta").set("schemaVersion", 3);
    let changes = 0;
    nodes.observeDeep(() => {
      changes += 1;
    });
    migrateDoc(doc);
    expect(changes).toBe(0);
    expect(zOf(nodes)).toEqual(keys);

    // A node written without a key (an old client) goes on top on the next run.
    nodes.set("group000000c", new Y.Map<unknown>([["id", "group000000c"]]));
    doc.getMap("meta").set("schemaVersion", 3);
    migrateDoc(doc);
    expect(zOf(nodes)).toEqual({ ...keys, group000000c: "lV" });
    expect(readZOrder(projectDoc(doc), BoardId.parse("board0000001"))).toEqual([
      "group000000b",
      "group000000a",
      "group000000c",
    ]);
  });

  it("version 4 keeps the moves a version 3 peer sends after the migration", () => {
    const [a, b, c, d, e] = ["a", "b", "c", "d", "e"].map((n) => NodeId.parse(`group000000${n}`));
    if (!a || !b || !c || !d || !e) throw new Error("No ids");
    const server = versionZeroDoc();
    migrateDoc(server);
    versionThreeBoard(server, [a, b, c, d], [a, b, c, d]);
    // A version 3 peer goes offline before the server migrates the document.
    const old = new Y.Doc();
    Y.applyUpdate(old, Y.encodeStateAsUpdate(server));
    const late: Uint8Array[] = [];
    old.on("update", (update: Uint8Array) => late.push(update));

    migrateDoc(server);
    followLegacyZOrder(server);
    const client = new Y.Doc();
    Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
    const boardId = BoardId.parse("board0000001");
    // A version 4 client brings B to the front meanwhile.
    reorderNode(projectDoc(client), boardId, b, "front");
    Y.applyUpdate(server, Y.encodeStateAsUpdate(client));
    expect(readZOrder(projectDoc(server), boardId)).toEqual([a, c, d, b]);

    // Offline, the version 3 peer brings A to the front, sends D to the back and adds E, the
    // version 3 way: through the zOrder array.
    const oldBoard = old.getMap("boards").get("board0000001") as Y.Map<unknown>;
    const legacy = oldBoard.get("zOrder") as Y.Array<string>;
    old.transact(() => {
      legacy.delete(0, 1);
      legacy.push([a]);
    });
    old.transact(() => {
      legacy.delete(2, 1);
      legacy.insert(0, [d]);
    });
    old.transact(() => {
      const node = new Y.Map<unknown>([["id", e]]);
      (oldBoard.get("nodes") as Y.Map<unknown>).set(e, node);
      legacy.push([e]);
    });
    expect(legacy.toArray()).toEqual([d, b, c, a, e]);

    // Its updates reach the server after the migration: each move lands on the keys.
    for (const update of late) Y.applyUpdate(server, update);
    expect(readZOrder(projectDoc(server), boardId)).toEqual([d, c, b, a, e]);
    // And the keys the server wrote reach the version 4 clients.
    Y.applyUpdate(client, Y.encodeStateAsUpdate(server, Y.encodeStateVector(client)));
    expect(readZOrder(projectDoc(client), boardId)).toEqual([d, c, b, a, e]);
  });

  /** A version 4 board with whiteboard nodes whose text is stored plain (or missing). */
  function versionFourBoard(doc: Y.Doc, texts: Record<string, [string, string | undefined]>) {
    const nodes = new Y.Map<unknown>();
    let z = 0;
    for (const [id, [type, text]] of Object.entries(texts)) {
      const node = new Y.Map<unknown>([
        ["id", id],
        ["type", type],
        ["x", 0],
        ["y", 0],
        ["w", 10],
        ["h", 10],
        ["rotation", 0],
        ["locked", false],
        ["z", `V${z++}V`],
      ]);
      if (text !== undefined) node.set("text", text);
      nodes.set(id, node);
    }
    doc.getMap("boards").set(
      "board0000001",
      new Y.Map<unknown>([
        ["id", "board0000001"],
        ["name", "Board 1"],
        ["order", 0],
        ["nodes", nodes],
        ["flows", new Y.Map()],
        ["startingPoints", new Y.Map()],
      ]),
    );
    doc.getMap("meta").set("schemaVersion", 4);
    return nodes;
  }

  const nodeOf = (doc: Y.Doc, id: string) =>
    (
      (doc.getMap("boards").get("board0000001") as Y.Map<unknown>).get("nodes") as Y.Map<unknown>
    ).get(id) as Y.Map<unknown>;

  /** Two clients that start from the server's state, as they do when they connect. */
  function clientsOf(server: Y.Doc): [Y.Doc, Y.Doc] {
    const pair = [new Y.Doc(), new Y.Doc()];
    for (const client of pair) Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
    return pair as [Y.Doc, Y.Doc];
  }

  /** Every update reaches every doc, whatever the order. */
  function syncAll(...docs: Y.Doc[]) {
    for (const from of docs) {
      for (const to of docs) {
        if (from !== to) Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));
      }
    }
  }

  it("version 5 shares the text of sticky, text and shape nodes, idempotently", () => {
    const doc = versionZeroDoc();
    migrateDoc(doc);
    versionFourBoard(doc, {
      stick0000001: ["sticky", "Express checkout?"],
      text00000001: ["text", "Open questions"],
      shape0000001: ["shape", undefined],
      group0000001: ["group", undefined],
    });
    migrateDoc(doc);
    expect(getSchemaVersion(doc)).toBe(CURRENT_SCHEMA_VERSION);
    for (const [id, value] of [
      ["stick0000001", "Express checkout?"],
      ["text00000001", "Open questions"],
      ["shape0000001", ""],
    ] as const) {
      const text = nodeOf(doc, id).get("text");
      expect(text).toBeInstanceOf(Y.Text);
      expect((text as Y.Text).toJSON()).toBe(value);
    }
    expect(nodeOf(doc, "group0000001").has("text")).toBe(false);

    const shared = nodeOf(doc, "stick0000001").get("text");
    doc.getMap("meta").set("schemaVersion", 4);
    migrateDoc(doc);
    expect(nodeOf(doc, "stick0000001").get("text")).toBe(shared);
  });

  it("version 5 keeps the concurrent first edits of two clients on a legacy text", () => {
    const server = versionZeroDoc();
    migrateDoc(server);
    versionFourBoard(server, { stick0000001: ["sticky", "note"] });
    // The server migrates at load, before any client gets the document.
    migrateDoc(server);
    const [a, b] = clientsOf(server);
    // Both start typing at once, before either sees the other.
    (nodeOf(a, "stick0000001").get("text") as Y.Text).insert(0, "A ");
    (nodeOf(b, "stick0000001").get("text") as Y.Text).insert(4, " B");
    syncAll(a, server, b);
    for (const doc of [a, b, server]) {
      expect((nodeOf(doc, "stick0000001").get("text") as Y.Text).toJSON()).toBe("A note B");
    }
  });

  it("version 5 shares the plain texts a version 4 peer writes after the migration", () => {
    const server = versionZeroDoc();
    migrateDoc(server);
    versionFourBoard(server, { stick0000001: ["sticky", "note"] });
    // A version 4 peer goes offline before the server migrates the document.
    const old = new Y.Doc();
    Y.applyUpdate(old, Y.encodeStateAsUpdate(server));
    migrateDoc(server);
    followLegacyNodeText(server);

    // Offline, it retypes the sticky and adds one, both as plain strings.
    nodeOf(old, "stick0000001").set("text", "note, edited offline");
    const nodes = (old.getMap("boards").get("board0000001") as Y.Map<unknown>).get(
      "nodes",
    ) as Y.Map<unknown>;
    nodes.set(
      "stick0000002",
      new Y.Map<unknown>([
        ["id", "stick0000002"],
        ["type", "sticky"],
        ["text", "added offline"],
      ]),
    );
    syncAll(old, server);
    // A node it added is shared as it wrote it.
    const added = nodeOf(server, "stick0000002").get("text");
    expect(added).toBeInstanceOf(Y.Text);
    expect((added as Y.Text).toJSON()).toBe("added offline");
    // Its edit of a node the migration shared raced the migration on the same field: one of them
    // wins (last writer wins), and either way every peer ends up with the same shared text.
    const edited = nodeOf(server, "stick0000001").get("text");
    expect(edited).toBeInstanceOf(Y.Text);
    expect(["note", "note, edited offline"]).toContain((edited as Y.Text).toJSON());
    expect(nodeOf(old, "stick0000001").get("text")).toBeInstanceOf(Y.Text);
    expect((nodeOf(old, "stick0000001").get("text") as Y.Text).toJSON()).toBe(
      (edited as Y.Text).toJSON(),
    );

    // The clients then edit the shared text concurrently without losing either change.
    const [a, b] = clientsOf(server);
    (nodeOf(a, "stick0000002").get("text") as Y.Text).insert(0, "A ");
    (nodeOf(b, "stick0000002").get("text") as Y.Text).insert(13, " B");
    syncAll(a, server, b);
    expect((nodeOf(a, "stick0000002").get("text") as Y.Text).toJSON()).toBe("A added offline B");
    expect((nodeOf(b, "stick0000002").get("text") as Y.Text).toJSON()).toBe("A added offline B");
  });

  /** A version 5 component (lists of props, slots and variant axes) in the project library. */
  function versionFiveComponent(doc: Y.Doc, id: string, fields: Record<string, unknown> = {}) {
    const components = doc.getMap("library").get("components") as Y.Map<unknown>;
    components.set(
      id,
      new Y.Map<unknown>(
        Object.entries({
          id,
          tag: "app-button",
          name: "Button",
          sourceDocId: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
          props: [
            { name: "variant", type: "enum", options: ["primary", "ghost"] },
            { name: "disabled", type: "boolean" },
          ],
          slots: [{ name: "label", default: "Click" }],
          encapsulation: "light",
          ...fields,
        }),
      ),
    );
  }

  const componentOf = (doc: Y.Doc, id: string) =>
    ((doc.getMap("library").get("components") as Y.Map<unknown>).get(id) as Y.Map<unknown>) ??
    new Y.Map();

  const readButton = (doc: Y.Doc) =>
    readComponent(projectDoc(doc), ComponentId.parse("comp00000001"));

  it("version 6 keys the lists of components next to them, idempotently", () => {
    const doc = versionZeroDoc();
    migrateDoc(doc);
    doc.getMap("meta").set("schemaVersion", 5);
    versionFiveComponent(doc, "comp00000001", { previewSnapshotIds: [ids.snapshot] });
    migrateDoc(doc);
    expect(getSchemaVersion(doc)).toBe(CURRENT_SCHEMA_VERSION);
    const component = componentOf(doc, "comp00000001");
    for (const key of ["propItems", "slotItems", "variantItems", "previewSnapshots"]) {
      expect(component.get(key)).toBeInstanceOf(Y.Map);
    }
    // The lists stay as a version 5 peer wrote them.
    expect(component.get("props")).toEqual([
      { name: "variant", type: "enum", options: ["primary", "ghost"] },
      { name: "disabled", type: "boolean" },
    ]);
    expect(readButton(doc)).toMatchObject({
      props: [
        { name: "variant", type: "enum", options: ["primary", "ghost"] },
        { name: "disabled", type: "boolean" },
      ],
      slots: [{ name: "label", default: "Click" }],
      variants: [],
      previewSnapshotIds: [ids.snapshot],
    });
    expect(() => projectDocToJSON(doc)).not.toThrow();

    const items = component.get("propItems");
    doc.getMap("meta").set("schemaVersion", 5);
    migrateDoc(doc);
    expect(componentOf(doc, "comp00000001").get("propItems")).toBe(items);
    followLegacyComponentItems(doc);
    expect(readButton(doc)?.props).toHaveLength(2);
  });

  /**
   * A server that migrated a version 5 component, a version 5 peer that went offline before the
   * migration and a version 6 client connected after it.
   */
  function versionFiveAndSix(): { server: Y.Doc; old: Y.Doc; client: Y.Doc } {
    const server = versionZeroDoc();
    migrateDoc(server);
    server.getMap("meta").set("schemaVersion", 5);
    versionFiveComponent(server, "comp00000001", { previewSnapshotIds: [ids.snapshot] });
    const old = new Y.Doc();
    Y.applyUpdate(old, Y.encodeStateAsUpdate(server));
    migrateDoc(server);
    followLegacyComponentItems(server);
    const client = new Y.Doc();
    Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
    return { server, old, client };
  }

  const deliver = (from: Y.Doc, to: Y.Doc) =>
    Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)));

  for (const order of ["version 5 first", "version 6 first"] as const) {
    it(`version 6 keeps independent edits of a version 5 and a version 6 peer (${order})`, () => {
      const { server, old, client } = versionFiveAndSix();
      const id = ComponentId.parse("comp00000001");
      const project = projectDoc(client);
      const variant = readComponent(project, id)?.props[0]?.id ?? "";
      // The version 6 client adds a prop, edits a field of one and adds a preview snapshot.
      addComponentItem(project, id, "props", { name: "href", type: "string" }, "user");
      updateComponentItem(project, id, "props", variant, { options: ["primary", "link"] }, "user");
      addComponentPreviewSnapshot(project, id, SnapshotId.parse("snap00000002"), "user");
      // Offline, the version 5 peer edits another field of the same prop and another prop, adds
      // a slot and drops the preview snapshot it had, writing whole lists.
      const legacy = componentOf(old, "comp00000001");
      legacy.set("props", [
        { name: "variant", type: "enum", options: ["primary", "ghost"], default: "primary" },
        { name: "disabled", type: "boolean", default: true },
      ]);
      legacy.set("slots", [{ name: "label", default: "Click" }, { name: "icon" }]);
      legacy.set("previewSnapshotIds", []);

      if (order === "version 5 first") {
        deliver(old, server);
        deliver(client, server);
      } else {
        deliver(client, server);
        deliver(old, server);
      }
      for (const doc of [client, old]) deliver(server, doc);
      deliver(client, server);

      const read = readButton(server);
      expect(read?.props).toEqual([
        {
          id: variant,
          name: "variant",
          type: "enum",
          options: ["primary", "link"],
          default: "primary",
        },
        expect.objectContaining({ name: "disabled", type: "boolean", default: true }),
        expect.objectContaining({ name: "href", type: "string" }),
      ]);
      expect(read?.slots.map((slot) => slot.name)).toEqual(["label", "icon"]);
      expect(read?.previewSnapshotIds).toEqual(["snap00000002"]);
      expect(readButton(client)).toEqual(read);
      expect(readButton(old)).toEqual(read);
    });
  }

  it("version 6 applies removals and moves of a version 5 peer without touching new items", () => {
    const { server, old, client } = versionFiveAndSix();
    const id = ComponentId.parse("comp00000001");
    addComponentItem(projectDoc(client), id, "props", { name: "href", type: "string" }, "user");
    componentOf(old, "comp00000001").set("props", [
      { name: "disabled", type: "boolean" },
      { name: "variant", type: "enum", options: ["primary", "ghost"] },
      { name: "tone", type: "string" },
    ]);
    deliver(client, server);
    deliver(old, server);
    expect(readButton(server)?.props.map((prop) => prop.name)).toEqual([
      "disabled",
      "variant",
      "tone",
      "href",
    ]);
    componentOf(old, "comp00000001").set("props", [{ name: "variant", type: "string" }]);
    deliver(old, server);
    expect(readButton(server)?.props.map((prop) => [prop.name, prop.type])).toEqual([
      ["variant", "string"],
      ["href", "string"],
    ]);
  });

  it("version 6 applies a version 5 reorder of preview snapshots and clears of optional lists", () => {
    const server = versionZeroDoc();
    migrateDoc(server);
    server.getMap("meta").set("schemaVersion", 5);
    const [first, second, third] = [ids.snapshot, "snap00000002", "snap00000003"];
    versionFiveComponent(server, "comp00000001", {
      variants: [{ name: "size", values: ["sm", "md"] }],
      previewSnapshotIds: [first, second, third],
    });
    const old = new Y.Doc();
    Y.applyUpdate(old, Y.encodeStateAsUpdate(server));
    migrateDoc(server);
    followLegacyComponentItems(server);
    expect(readButton(server)?.previewSnapshotIds).toEqual([first, second, third]);

    const legacy = componentOf(old, "comp00000001");
    legacy.set("previewSnapshotIds", [third, first, second]);
    deliver(old, server);
    expect(readButton(server)?.previewSnapshotIds).toEqual([third, first, second]);

    // Removing an optional list clears it, as the version 5 peer sees it.
    legacy.delete("variants");
    legacy.delete("previewSnapshotIds");
    deliver(old, server);
    expect(readButton(server)?.variants).toEqual([]);
    expect(readButton(server)?.previewSnapshotIds).toEqual([]);
    expect(componentOf(server, "comp00000001").get("variantItems")).toBeInstanceOf(Y.Map);
  });

  it("version 6 keys a component a version 5 peer adds after the migration", () => {
    const { server, old } = versionFiveAndSix();
    versionFiveComponent(old, "comp00000002", { tag: "app-card", name: "Card" });
    deliver(old, server);
    const added = componentOf(server, "comp00000002");
    expect(added.get("propItems")).toBeInstanceOf(Y.Map);
    expect(
      readComponent(projectDoc(server), ComponentId.parse("comp00000002"))?.props.map(
        (prop) => prop.name,
      ),
    ).toEqual(["variant", "disabled"]);
  });

  it("version 6 lets two clients add props to a migrated component without losing either", () => {
    const server = versionZeroDoc();
    migrateDoc(server);
    server.getMap("meta").set("schemaVersion", 5);
    versionFiveComponent(server, "comp00000001");
    migrateDoc(server);
    const [a, b] = clientsOf(server);
    const id = ComponentId.parse("comp00000001");
    addComponentItem(projectDoc(a), id, "props", { name: "href", type: "string" }, "user");
    addComponentItem(projectDoc(b), id, "props", { name: "size", type: "string" }, "user");
    syncAll(a, server, b);
    const read = readButton(server)?.props.map((prop) => prop.name);
    expect(read?.slice(0, 2)).toEqual(["variant", "disabled"]);
    expect([...(read ?? [])].sort()).toEqual(["disabled", "href", "size", "variant"]);
    expect(readButton(a)).toEqual(readButton(server));
    expect(readButton(b)).toEqual(readButton(server));
  });

  /** A page in the version 6 layout: the whole meta as one plain value. */
  function versionSixPage(doc: Y.Doc, meta: unknown) {
    doc.getMap("pages").set(
      "page00000001",
      new Y.Map<unknown>([
        ["id", "page00000001"],
        ["name", "Cart"],
        ["sourceDocId", "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"],
        ["meta", meta],
        ["attachments", new Y.Array()],
        ["datasets", new Y.Map()],
        ["kind", "screen"],
        ["deterministic", true],
      ]),
    );
    doc.getMap("meta").set("schemaVersion", 6);
  }
  const pageOf = (doc: Y.Doc) => doc.getMap("pages").get("page00000001") as Y.Map<unknown>;
  const metaOf = (doc: Y.Doc) => projectDoc(doc).pages.get(PageId.parse("page00000001"))?.meta;
  const LEGACY = {
    title: "Your cart",
    tags: [
      { name: "description", content: "Review your cart" },
      { name: "robots", content: "noindex" },
    ],
  };

  it("version 7 stores page meta per field, keeping the legacy value, idempotently", () => {
    const doc = versionZeroDoc();
    migrateDoc(doc);
    versionSixPage(doc, LEGACY);
    migrateDoc(doc);
    expect(getSchemaVersion(doc)).toBe(CURRENT_SCHEMA_VERSION);
    const page = pageOf(doc);
    expect(page.get("title")).toBe("Your cart");
    expect(page.get("metaTags")).toBeInstanceOf(Y.Map);
    expect(page.get("meta")).toEqual(LEGACY);
    expect(metaOf(doc)).toEqual({
      title: "Your cart",
      tags: [
        { id: "m0", name: "description", content: "Review your cart" },
        { id: "m1", name: "robots", content: "noindex" },
      ],
    });
    expect(projectDocToJSON(doc).pages).toBeDefined();

    const tags = page.get("metaTags");
    doc.getMap("meta").set("schemaVersion", 6);
    migrateDoc(doc);
    expect(page.get("metaTags")).toBe(tags);
    expect(metaOf(doc)?.tags).toHaveLength(2);
  });

  it("version 7 lays out a page without title or tags", () => {
    const doc = versionZeroDoc();
    migrateDoc(doc);
    versionSixPage(doc, { tags: [] });
    migrateDoc(doc);
    expect(pageOf(doc).has("title")).toBe(false);
    expect(metaOf(doc)).toEqual({ tags: [] });
  });

  it("version 7 converges when two servers migrate the same document at once", () => {
    const doc = versionZeroDoc();
    migrateDoc(doc);
    versionSixPage(doc, LEGACY);
    const [a, b] = clientsOf(doc);
    migrateDoc(a);
    migrateDoc(b);
    syncAll(a, b);
    expect(metaOf(a)).toEqual(metaOf(b));
    expect(metaOf(a)?.tags.map((tag) => tag.id)).toEqual(["m0", "m1"]);
    expect(metaOf(a)?.title).toBe("Your cart");
  });

  it("version 7 applies the page meta a version 6 peer writes after the migration", () => {
    const server = versionZeroDoc();
    migrateDoc(server);
    versionSixPage(server, LEGACY);
    // A version 6 peer goes offline before the server migrates the document.
    const old = new Y.Doc();
    Y.applyUpdate(old, Y.encodeStateAsUpdate(server));
    migrateDoc(server);
    followLegacyPageMeta(server);
    const [client] = clientsOf(server);
    // A current client edits the robots tag while the old peer, offline, retitles the page,
    // edits the description and adds a tag, writing the whole legacy value.
    const robots = (pageOf(client).get("metaTags") as Y.Map<Y.Map<unknown>>).get("m1");
    robots?.set("content", "noindex, nofollow");
    pageOf(old).set("meta", {
      title: "Basket",
      tags: [
        { name: "description", content: "Your basket" },
        { name: "robots", content: "noindex" },
        { name: "author", content: "Acme" },
      ],
    });
    syncAll(old, server, client);
    for (const doc of [server, client]) {
      expect(metaOf(doc)).toEqual({
        title: "Basket",
        tags: [
          { id: expect.any(String) as string, name: "description", content: "Your basket" },
          { id: "m1", name: "robots", content: "noindex, nofollow" },
          { id: expect.any(String) as string, name: "author", content: "Acme" },
        ],
      });
    }
    // A page the old peer adds is laid out as the migration does.
    old.getMap("pages").set(
      "page00000002",
      new Y.Map<unknown>([
        ["id", "page00000002"],
        ["meta", { title: "New", tags: [{ name: "a", content: "b" }] }],
      ]),
    );
    syncAll(old, server, client);
    const added = client.getMap("pages").get("page00000002") as Y.Map<unknown>;
    expect(added.get("metaTags")).toBeInstanceOf(Y.Map);
    expect(added.get("title")).toBe("New");
  });

  it("refuses documents newer than the current version", () => {
    const doc = versionZeroDoc();
    doc.getMap("meta").set("schemaVersion", CURRENT_SCHEMA_VERSION + 1);
    expect(canOpen(doc)).toBe(false);
    expect(() => migrateDoc(doc)).toThrow(UnsupportedSchemaVersionError);
  });

  it("lets the recorded version override a newer version only the document claims", () => {
    const doc = versionZeroDoc();
    migrateDoc(doc);
    const before = projectDocToJSON(doc);
    doc.getMap("meta").set("schemaVersion", 999);
    migrateDoc(doc, CURRENT_SCHEMA_VERSION);
    expect(getSchemaVersion(doc)).toBe(CURRENT_SCHEMA_VERSION);
    expect(projectDocToJSON(doc)).toEqual(before);

    // An older record re-runs the (idempotent) migrations from there.
    doc.getMap("meta").set("schemaVersion", 999);
    migrateDoc(doc, 1);
    expect(getSchemaVersion(doc)).toBe(CURRENT_SCHEMA_VERSION);
    expect(projectDocToJSON(doc)).toEqual(before);
  });

  it("refuses a newer document when the record is newer too", () => {
    const doc = versionZeroDoc();
    doc.getMap("meta").set("schemaVersion", CURRENT_SCHEMA_VERSION + 1);
    expect(() => migrateDoc(doc, CURRENT_SCHEMA_VERSION + 1)).toThrow(
      UnsupportedSchemaVersionError,
    );
  });

  it("refuses a newer record even when the document claims an older version, changing nothing", () => {
    const doc = versionZeroDoc();
    migrateDoc(doc);
    doc.getMap("meta").set("schemaVersion", 1);
    const before = Y.encodeStateVector(doc);
    expect(() => migrateDoc(doc, CURRENT_SCHEMA_VERSION + 1)).toThrow(
      UnsupportedSchemaVersionError,
    );
    expect(Y.encodeStateVector(doc)).toEqual(before);
    expect(getSchemaVersion(doc)).toBe(1);
  });

  it("opens documents at or below the current version", () => {
    expect(canOpen(versionZeroDoc())).toBe(true);
    const doc = versionZeroDoc();
    migrateDoc(doc);
    expect(canOpen(doc)).toBe(true);
  });

  it("version 15 keeps connectors written at version 14 unchanged and valid", () => {
    const project = emptyProject();
    const connector = ConnectorNode.parse(nodeFixtures.connector);
    addNode(project, BOARD, connector, "system");
    project.doc.getMap("meta").set("schemaVersion", 14);
    const before = projectDocToJSON(project.doc);
    migrateDoc(project.doc);
    expect(getSchemaVersion(project.doc)).toBe(CURRENT_SCHEMA_VERSION);
    const after = projectDocToJSON(project.doc);
    expect(after.boards[BOARD]).toEqual(before.boards[BOARD]);
    const stored = project.boards.at(BOARD)!.record("nodes")!.get(connector.id);
    expect(ConnectorNode.parse(stored)).toMatchObject(connector);
    expect(stored).not.toHaveProperty("proposalId");
  });

  it("version 16 resolves duplicate legacy adoptions once, including dormant sections", () => {
    const project = emptyProject();
    const section = SectionNode.parse(nodeFixtures.section);
    const first = section.wireframe!.proposals[0]!;
    section.role = "default";
    section.wireframe!.proposals = [
      { ...first, status: "adopted" },
      { ...first, status: "archived" },
      { ...first, id: "second", status: "adopted" },
      { ...first, id: "third" },
    ];
    addNode(project, BOARD, section, "system");
    const nodes = project.boards.at(BOARD)!.record("nodes")!;
    for (let pass = 0; pass < 2; pass++) {
      project.meta.y.set("schemaVersion", 15);
      migrateDoc(project.doc);
      expect(getSchemaVersion(project.doc)).toBe(CURRENT_SCHEMA_VERSION);
      const meta = SectionNode.parse(nodes.get(section.id)).wireframe!;
      expect(meta.adoption?.adoptedId).toBe(first.id);
      expect(meta.proposals.map((p) => p.status)).toEqual(["adopted", "archived", "active"]);
    }
  });

  it("version 17 keeps nested frames blocked on existing pages", () => {
    const project = emptyProject();
    const page = addPage(project, Page.parse(pageFixture), "system");
    project.meta.y.set("schemaVersion", 16);
    const before = projectDocToJSON(project.doc).pages;
    migrateDoc(project.doc);
    expect(getSchemaVersion(project.doc)).toBe(CURRENT_SCHEMA_VERSION);
    expect(projectDocToJSON(project.doc).pages).toEqual(before);
    expect(project.pages.get(page.id)).not.toHaveProperty("allowFrames");
  });
});
