import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { projectFixture } from "../doc/fixtures";
import { transactionOrigin, type DocOrigin } from "../ydoc/accessors";
import { createProjectDoc, projectDoc, projectDocToJSON } from "../ydoc/project-doc";
import {
  canOpen,
  CURRENT_SCHEMA_VERSION,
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
});
