import { describe, expect, it } from "vitest";
import { isRejectedUpdate, parseAccessMessage, parsePersistenceMessage } from "./sync-status";

/** A Hocuspocus frame: routing key (var string), message type (var uint), payload bytes. */
function frame(key: string, type: number, ...payload: number[]): Uint8Array {
  const name = new TextEncoder().encode(key);
  return new Uint8Array([name.length, ...name, type, ...payload]);
}

describe("isRejectedUpdate", () => {
  it.each([
    ["a rejected update", frame("doc:abc", 8, 0), true],
    ["an applied update", frame("doc:abc", 8, 1), false],
    ["a sync message", frame("doc:abc", 0, 0), false],
    ["a stateless message", frame("doc:abc", 5, 0), false],
    ["a truncated status", frame("doc:abc", 8), false],
    ["an empty frame", new Uint8Array(), false],
  ])("%s", (_label, data, expected) => {
    expect(isRejectedUpdate(data)).toBe(expected);
    expect(isRejectedUpdate(data.buffer)).toBe(expected);
  });

  it("reads routing keys longer than one length byte", () => {
    const key = `doc:${"x".repeat(200)}`;
    const name = new TextEncoder().encode(key);
    const data = new Uint8Array([0x80 | (name.length & 0x7f), name.length >> 7, ...name, 8, 0]);
    expect(isRejectedUpdate(data)).toBe(true);
  });

  it("ignores anything that is not binary", () => {
    expect(isRejectedUpdate("text")).toBe(false);
    expect(isRejectedUpdate(null)).toBe(false);
  });
});

describe("parseAccessMessage", () => {
  it("accepts the access message", () => {
    expect(parseAccessMessage('{"type":"access","readOnly":true}')).toEqual({
      type: "access",
      readOnly: true,
    });
  });

  it.each(['{"type":"other","readOnly":true}', '{"type":"access"}', "not json", "null"])(
    "rejects %s",
    (payload) => {
      expect(parseAccessMessage(payload)).toBeNull();
    },
  );
});

describe("parsePersistenceMessage", () => {
  it("accepts the persistence message", () => {
    expect(
      parsePersistenceMessage('{"type":"persistence","saved":false,"accepting":true}'),
    ).toEqual({ type: "persistence", saved: false, accepting: true });
  });

  it.each([
    '{"type":"access","readOnly":true}',
    '{"type":"persistence","saved":true}',
    "not json",
    "null",
  ])("rejects %s", (payload) => {
    expect(parsePersistenceMessage(payload)).toBeNull();
  });
});
