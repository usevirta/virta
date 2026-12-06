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

  it("refuses documents newer than the current version", () => {
    const doc = versionZeroDoc();
    doc.getMap("meta").set("schemaVersion", CURRENT_SCHEMA_VERSION + 1);
    expect(canOpen(doc)).toBe(false);
    expect(() => migrateDoc(doc)).toThrow(UnsupportedSchemaVersionError);
  });

  it("opens documents at or below the current version", () => {
    expect(canOpen(versionZeroDoc())).toBe(true);
    const doc = versionZeroDoc();
    migrateDoc(doc);
    expect(canOpen(doc)).toBe(true);
  });
});
