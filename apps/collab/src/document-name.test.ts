import { describe, expect, it } from "vitest";
import { documentName, parseDocumentName } from "./document-name";

const id = "0b0f0f0e-4a52-4a8e-9a3b-8f1c2d3e4f50";

describe("document names", () => {
  it("round-trips a docs id", () => {
    expect(documentName(id)).toBe(`doc:${id}`);
    expect(parseDocumentName(documentName(id))).toBe(id);
  });

  it.each([
    ["missing prefix", id],
    ["other prefix", `page:${id}`],
    ["uppercase id", `doc:${id.toUpperCase()}`],
    ["not a uuid", "doc:abc"],
    ["trailing data", `doc:${id}/x`],
    ["empty", ""],
  ])("rejects %s", (_label, name) => {
    expect(parseDocumentName(name)).toBeNull();
  });

  it("refuses to build a name from a non-canonical id", () => {
    expect(() => documentName(id.toUpperCase())).toThrow();
  });
});
