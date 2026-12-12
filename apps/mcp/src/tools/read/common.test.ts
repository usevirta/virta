import { describe, expect, it } from "vitest";
import {
  budgeted,
  capped,
  clip,
  configureCursorKey,
  CursorInput,
  decodeCursor,
  encodeCursor,
  MAX_RESPONSE_CHARS,
  pageOf,
  paging,
} from "./common";

const keyOf = (item: { id: string }) => item.id;
const items = (...ids: string[]) => ids.map((id) => ({ id }));
const SCOPE = ["project-1", null];
const page = (limit: number, cursor?: string) =>
  paging("l", SCOPE, cursor === undefined ? { limit } : { limit, cursor });

const invalidCursor = expect.objectContaining({
  code: "validation",
  issues: [expect.objectContaining({ path: ["cursor"], code: "invalid_cursor" })],
}) as Error;

describe("read paging", () => {
  it("pages in key order and ends with a null cursor", () => {
    const list = items("c", "a", "d", "b");
    const first = pageOf(page(3), list, keyOf);
    expect(first.items.map(keyOf)).toEqual(["a", "b", "c"]);
    const second = pageOf(page(3, first.nextCursor ?? ""), list, keyOf);
    expect(second).toEqual({ items: [{ id: "d" }], nextCursor: null });
  });

  it("stays correct when items are added or removed between pages", () => {
    const first = pageOf(page(2), items("a", "b", "c", "d"), keyOf);
    // "b" went away and "aa" (before the cursor) and "e" arrived.
    const second = pageOf(page(2, first.nextCursor ?? ""), items("a", "aa", "c", "d", "e"), keyOf);
    expect(second.items.map(keyOf)).toEqual(["c", "d"]);
    expect(second.nextCursor).not.toBeNull();
  });

  it("gives no cursor when the last page is exactly full", () => {
    expect(pageOf(page(2), items("a", "b"), keyOf).nextCursor).toBeNull();
  });

  it("refuses a cursor of another list, scope or filters, altered or malformed", () => {
    const cursor = encodeCursor("l", SCOPE, "a");
    expect(decodeCursor("l", SCOPE, cursor)).toBe("a");
    const [payload, mac] = cursor.split(".");
    const forged = `${Buffer.from("zzz").toString("base64url")}.${mac ?? ""}`;
    for (const [list, scope, value] of [
      ["other", SCOPE, cursor],
      ["l", ["project-2", null], cursor],
      ["l", ["project-1", "a filter"], cursor],
      ["l", SCOPE, forged],
      ["l", SCOPE, `${payload ?? ""}.${"A".repeat(22)}`],
      ["l", SCOPE, "%%%"],
      ["l", SCOPE, `${cursor}.extra`],
    ] as const) {
      expect(() => decodeCursor(list, scope, value)).toThrow(invalidCursor);
    }
  });

  it("checks the cursor when the paging is made, before anything is read", () => {
    expect(() => paging("l", SCOPE, { limit: 1, cursor: "nope" })).toThrow(invalidCursor);
  });

  it("refuses the cursors of another server key", () => {
    configureCursorKey("first secret of at least thirty-two chars");
    const cursor = encodeCursor("l", SCOPE, "a");
    configureCursorKey("second secret of at least thirty-two chars");
    expect(() => decodeCursor("l", SCOPE, cursor)).toThrow(invalidCursor);
    configureCursorKey("first secret of at least thirty-two chars");
    expect(decodeCursor("l", SCOPE, cursor)).toBe("a");
  });

  it("emits cursors the input schema accepts, and refuses unbounded keys", () => {
    const longest = "k".repeat(128);
    const cursor = encodeCursor("l", ["x".repeat(10_000)], longest);
    expect(CursorInput.safeParse(cursor).success).toBe(true);
    expect(() => encodeCursor("l", SCOPE, "k".repeat(129))).toThrow();
  });

  it("clips long texts and caps long lists, flagging both", () => {
    expect(clip("abcdef", 3)).toEqual({ text: "abc", truncated: true });
    expect(clip("abc", 3)).toEqual({ text: "abc", truncated: false });
    expect(capped([1, 2, 3], 2)).toEqual({ items: [1, 2], truncated: true });
    expect(capped([1, 2], 2)).toEqual({ items: [1, 2], truncated: false });
  });

  it("refuses a result over the overall response budget", () => {
    expect(budgeted({ a: 1 })).toBe('{"a":1}');
    expect(() => budgeted({ text: "x".repeat(MAX_RESPONSE_CHARS) })).toThrow(
      expect.objectContaining({
        code: "validation",
        issues: [expect.objectContaining({ code: "response_too_large" })],
      }),
    );
  });
});
