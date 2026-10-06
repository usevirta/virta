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
