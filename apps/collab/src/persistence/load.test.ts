import {
  BoardId,
  ComponentId,
  createPageSourceDoc,
  createProjectDoc,
  CURRENT_SCHEMA_VERSION,
  getSchemaVersion,
  PageId,
  projectDoc,
  readComponent,
} from "@virta/schema";
import { readZOrder } from "@virta/schema/ops";
import { describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import {
  DocNotFoundError,
  DocumentLoadError,
  hydrate,
  loadDocument,
  SYSTEM_ACTOR,
  toLoadError,
} from "./load";
import type { DocStore, StoredDoc } from "./store";

const settings = {
  breakpoints: [{ id: "desktop", name: "Desktop", width: 1440 }],
  defaultBreakpointId: "desktop",
  visualEditor: { writeTailwind: false },
};

/** A project document written before schema versioning: no meta.schemaVersion. */
function legacyProjectState(): Uint8Array {
  const doc = new Y.Doc();
  doc.getMap("meta").set("name", "Legacy");
  return Y.encodeStateAsUpdate(doc);
}

function stored(partial: Partial<StoredDoc>): StoredDoc {
  return {
    kind: "project",
    schemaVersion: CURRENT_SCHEMA_VERSION,
    checkpoint: null,
    updates: [],
    ...partial,
  };
}

describe("hydrate", () => {
  it("applies the checkpoint, then the later updates", () => {
    const source = createProjectDoc({ settings, libraryPrefix: "app" }, "system");
    const checkpoint = Y.encodeStateAsUpdate(source);
    const updates: Uint8Array[] = [];
    source.on("update", (update: Uint8Array) => updates.push(update));
    source.getMap("boards").set("b1", "first");
    source.getMap("boards").set("b1", "second");

    const doc = new Y.Doc();
    const result = hydrate(doc, stored({ checkpoint, updates }));
    expect(result).toEqual({ migration: null, schemaVersion: null });
    expect(doc.getMap("boards").get("b1")).toBe("second");
    expect(Y.encodeStateVector(doc)).toEqual(Y.encodeStateVector(source));
  });

  it("migrates an older project document and returns the migration update", () => {
    const doc = new Y.Doc();
    const checkpoint = legacyProjectState();
    const result = hydrate(doc, stored({ schemaVersion: 0, checkpoint }));
    expect(getSchemaVersion(doc)).toBe(CURRENT_SCHEMA_VERSION);
    expect(doc.getMap("meta").get("name")).toBe("Legacy");
    expect(result.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(result.migration).not.toBeNull();

    // Replaying the stored state plus the migration needs no further migration.
    const reloaded = new Y.Doc();
    const again = hydrate(
      reloaded,
      stored({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        checkpoint,
        updates: [result.migration as Uint8Array],
      }),
    );
    expect(again).toEqual({ migration: null, schemaVersion: null });
    expect(reloaded.getMap("meta").toJSON()).toEqual(doc.getMap("meta").toJSON());
  });

  it("realigns a stale docs.schema_version without writing an update", () => {
    const checkpoint = Y.encodeStateAsUpdate(
      createProjectDoc({ settings, libraryPrefix: "app" }, "system"),
    );
    expect(hydrate(new Y.Doc(), stored({ schemaVersion: 0, checkpoint }))).toEqual({
      migration: null,
      schemaVersion: CURRENT_SCHEMA_VERSION,
    });
  });

  it("refuses a project document a newer server migrated", () => {
    const newer = new Y.Doc();
    newer.getMap("meta").set("schemaVersion", CURRENT_SCHEMA_VERSION + 1);
    expect(() =>
      hydrate(
        new Y.Doc(),
        stored({
          schemaVersion: CURRENT_SCHEMA_VERSION + 1,
          checkpoint: Y.encodeStateAsUpdate(newer),
        }),
      ),
    ).toThrow(/newer than the supported version/);
  });

  it("refuses a document a newer server recorded even if the document claims less", () => {
    const checkpoint = Y.encodeStateAsUpdate(
      createProjectDoc({ settings, libraryPrefix: "app" }, "system"),
    );
    expect(() =>
      hydrate(new Y.Doc(), stored({ schemaVersion: CURRENT_SCHEMA_VERSION + 1, checkpoint })),
    ).toThrow(/newer than the supported version/);
  });

  it("ignores a newer version that only the document claims and persists the correction", () => {
    const tampered = createProjectDoc({ settings, libraryPrefix: "app" }, "system");
    tampered.getMap("meta").set("schemaVersion", 999);
    const doc = new Y.Doc();
    const result = hydrate(doc, stored({ checkpoint: Y.encodeStateAsUpdate(tampered) }));
    expect(getSchemaVersion(doc)).toBe(CURRENT_SCHEMA_VERSION);
    expect(result.schemaVersion).toBeNull();
    expect(result.migration).not.toBeNull();

    const reloaded = new Y.Doc();
    Y.applyUpdate(reloaded, Y.encodeStateAsUpdate(tampered));
    Y.applyUpdate(reloaded, result.migration ?? new Uint8Array());
    expect(getSchemaVersion(reloaded)).toBe(CURRENT_SCHEMA_VERSION);
  });

  it("does not migrate source subdocuments", () => {
    const page = createPageSourceDoc({ html: "<p>hi</p>" }, "system");
    const doc = new Y.Doc();
    const result = hydrate(doc, stored({ kind: "page", checkpoint: Y.encodeStateAsUpdate(page) }));
    expect(result).toEqual({ migration: null, schemaVersion: null });
    expect(doc.getMap("meta").size).toBe(0);
    expect(doc.getText("html").toJSON()).toBe("<p>hi</p>");
  });

  it("loads an empty document without a checkpoint", () => {
    const doc = new Y.Doc();
    expect(hydrate(doc, stored({ kind: "component" }))).toEqual({
      migration: null,
      schemaVersion: null,
    });
  });
});

describe("loadDocument", () => {
  const storeWith = (doc: StoredDoc | null) => {
    const append = vi.fn(() => Promise.resolve());
    const recordMigration = vi.fn(() => Promise.resolve());
    const store: DocStore = { load: () => Promise.resolve(doc), append, recordMigration };
    return { store, append, recordMigration };
  };

  it("persists the migration as a system update with the new schema version", async () => {
    const { store, recordMigration } = storeWith(
      stored({ schemaVersion: 0, checkpoint: legacyProjectState() }),
    );
    await loadDocument(store, "doc-1", new Y.Doc());
    expect(recordMigration).toHaveBeenCalledWith(
      "doc-1",
      { update: expect.any(Uint8Array) as Uint8Array, actor: SYSTEM_ACTOR },
      CURRENT_SCHEMA_VERSION,
    );
  });

  it("writes nothing for an up-to-date document", async () => {
    const checkpoint = Y.encodeStateAsUpdate(
      createProjectDoc({ settings, libraryPrefix: "app" }, "system"),
    );
    const { store, append, recordMigration } = storeWith(
      stored({ schemaVersion: CURRENT_SCHEMA_VERSION, checkpoint }),
    );
    await loadDocument(store, "doc-1", new Y.Doc());
    expect(recordMigration).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
  });

  it("never records a lower version over one a newer server recorded", async () => {
    const legacy = stored({
      schemaVersion: CURRENT_SCHEMA_VERSION + 1,
      checkpoint: legacyProjectState(),
    });
    const { store, append, recordMigration } = storeWith(legacy);
    await expect(loadDocument(store, "doc-1", new Y.Doc())).rejects.toThrow(
      /newer than the supported version/,
    );
    expect(recordMigration).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
  });

  it("carries a version 3 peer's late layer move over to the version 4 keys", async () => {
    // A version 3 board: nodes without keys, the order in the zOrder array.
    const source = createProjectDoc({ settings, libraryPrefix: "app" }, "system");
    const nodes = new Y.Map<unknown>();
    for (const id of ["frame000000a", "frame000000b"]) nodes.set(id, new Y.Map([["id", id]]));
    source.getMap("boards").set(
      "board0000001",
      new Y.Map<unknown>([
        ["id", "board0000001"],
        ["nodes", nodes],
        ["zOrder", Y.Array.from(["frame000000a", "frame000000b"])],
      ]),
    );
    source.getMap("meta").set("schemaVersion", 3);
    const checkpoint = Y.encodeStateAsUpdate(source);
    // The peer moves A to the front offline, before the server migrates the document.
    const old = new Y.Doc();
    Y.applyUpdate(old, checkpoint);
    const late: Uint8Array[] = [];
    old.on("update", (update: Uint8Array) => late.push(update));
    const legacy = (old.getMap("boards").get("board0000001") as Y.Map<unknown>).get("zOrder");
    old.transact(() => {
      (legacy as Y.Array<string>).delete(0, 1);
      (legacy as Y.Array<string>).push(["frame000000a"]);
    });

    const doc = new Y.Doc();
    await loadDocument(storeWith(stored({ schemaVersion: 3, checkpoint })).store, "doc-1", doc);
    const boardId = BoardId.parse("board0000001");
    expect(readZOrder(projectDoc(doc), boardId)).toEqual(["frame000000a", "frame000000b"]);
    for (const update of late) Y.applyUpdate(doc, update);
    expect(readZOrder(projectDoc(doc), boardId)).toEqual(["frame000000b", "frame000000a"]);
  });

  it("keys the component props a version 5 peer adds after the version 6 migration", async () => {
    const source = createProjectDoc({ settings, libraryPrefix: "app" }, "system");
    source.getMap("meta").set("schemaVersion", 5);
    const checkpoint = Y.encodeStateAsUpdate(source);
    // The peer adds a component offline, with its props as a list, before the server migrates.
    const old = new Y.Doc();
    Y.applyUpdate(old, checkpoint);
    const late: Uint8Array[] = [];
    old.on("update", (update: Uint8Array) => late.push(update));
    const components = old.getMap("library").get("components") as Y.Map<unknown>;
    components.set(
      "comp00000001",
      new Y.Map<unknown>(
        Object.entries({
          id: "comp00000001",
          tag: "app-button",
          name: "Button",
          sourceDocId: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
          props: [{ name: "variant", type: "string" }],
          slots: [],
          encapsulation: "light",
        }),
      ),
    );

    const doc = new Y.Doc();
    await loadDocument(storeWith(stored({ schemaVersion: 5, checkpoint })).store, "doc-1", doc);
    expect(getSchemaVersion(doc)).toBe(CURRENT_SCHEMA_VERSION);
    for (const update of late) Y.applyUpdate(doc, update);
    const id = ComponentId.parse("comp00000001");
    const stored6 = (doc.getMap("library").get("components") as Y.Map<unknown>).get(id);
    expect((stored6 as Y.Map<unknown>).get("propItems")).toBeInstanceOf(Y.Map);
    expect(readComponent(projectDoc(doc), id)?.props.map((prop) => prop.name)).toEqual(["variant"]);
  });

  it("carries a version 6 peer's late page meta write over to the version 7 keys", async () => {
    const source = createProjectDoc({ settings, libraryPrefix: "app" }, "system");
    source.getMap("pages").set(
      "page00000001",
      new Y.Map<unknown>([
        ["id", "page00000001"],
        ["name", "Cart"],
        ["sourceDocId", "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"],
        ["meta", { title: "Cart", tags: [{ name: "robots", content: "noindex" }] }],
        ["attachments", new Y.Array()],
        ["datasets", new Y.Map()],
        ["kind", "screen"],
        ["deterministic", true],
      ]),
    );
    source.getMap("meta").set("schemaVersion", CURRENT_SCHEMA_VERSION - 1);
    const checkpoint = Y.encodeStateAsUpdate(source);
    // The peer retitles the page offline, before the server migrates the document.
    const old = new Y.Doc();
    Y.applyUpdate(old, checkpoint);
    const late: Uint8Array[] = [];
    old.on("update", (update: Uint8Array) => late.push(update));
    (old.getMap("pages").get("page00000001") as Y.Map<unknown>).set("meta", {
      title: "Basket",
      tags: [{ name: "robots", content: "noindex" }],
    });

    const doc = new Y.Doc();
    const loaded = stored({ schemaVersion: CURRENT_SCHEMA_VERSION - 1, checkpoint });
    await loadDocument(storeWith(loaded).store, "doc-1", doc);
    const pageId = PageId.parse("page00000001");
    expect(projectDoc(doc).pages.get(pageId)?.meta).toEqual({
      title: "Cart",
      tags: [{ id: "m0", name: "robots", content: "noindex" }],
    });
    for (const update of late) Y.applyUpdate(doc, update);
    expect(projectDoc(doc).pages.get(pageId)?.meta).toEqual({
      title: "Basket",
      tags: [{ id: "m0", name: "robots", content: "noindex" }],
    });
  });

  it("fails for a missing document", async () => {
    await expect(loadDocument(storeWith(null).store, "doc-1", new Y.Doc())).rejects.toBeInstanceOf(
      DocNotFoundError,
    );
  });
});

describe("toLoadError", () => {
  it("marks a too-new schema with its own stable reason", () => {
    const newer = new Y.Doc();
    newer.getMap("meta").set("schemaVersion", CURRENT_SCHEMA_VERSION + 1);
    let cause: unknown;
    try {
      hydrate(
        new Y.Doc(),
        stored({
          schemaVersion: CURRENT_SCHEMA_VERSION + 1,
          checkpoint: Y.encodeStateAsUpdate(newer),
        }),
      );
    } catch (error) {
      cause = error;
    }
    const error = toLoadError(cause);
    expect(error).toBeInstanceOf(DocumentLoadError);
    expect(error.reason).toBe("schema_unsupported");
    expect(error.cause).toBe(cause);
  });

  it("gives every other failure the generic reason", () => {
    expect(toLoadError(new DocNotFoundError("d1")).reason).toBe("load_failed");
    expect(toLoadError(new Error("db down")).reason).toBe("load_failed");
  });
});
