import { describe, expect, it } from "vitest";
import { accessReadOnly, addWriteVeto } from "./write-gate";

describe("write gate", () => {
  it("keeps the access mode and refuses writes a veto refuses when read", () => {
    const connection = { readOnly: false };
    let refusing = false;
    let reads = 0;
    addWriteVeto(connection, () => {
      reads += 1;
      return refusing;
    });
    expect(connection.readOnly).toBe(false);
    refusing = true;
    expect(connection.readOnly).toBe(true);
    expect(accessReadOnly(connection)).toBe(false);

    // A read-only connection is refused without asking the vetoes.
    connection.readOnly = true;
    const before = reads;
    expect(connection.readOnly).toBe(true);
    expect(reads).toBe(before);
    expect(accessReadOnly(connection)).toBe(true);
  });

  it("falls back to the plain flag without a veto", () => {
    expect(accessReadOnly({ readOnly: true })).toBe(true);
  });

  it("refuses a connection whose flag is not a plain property", () => {
    const connection = {
      get readOnly() {
        return false;
      },
    };
    expect(() => addWriteVeto(connection, () => true)).toThrow(/plain writable property/);
  });
});
