import { describe, expect, it, vi } from "vitest";
import { AuditService, decodeCursor, encodeCursor, redactMeta } from "./audit.service";
import type { Db } from "@virta/schema/db";

function fakeDb() {
  const values = vi.fn().mockResolvedValue(undefined);
  const insert = vi.fn().mockReturnValue({ values });
  return { db: { insert } as unknown as Db, insert, values };
}

describe("AuditService.record", () => {
  it("writes one audit_log row with defaults for optional fields", async () => {
    const { db, insert, values } = fakeDb();
    await new AuditService(db).record({
      workspaceId: "w1",
      actorId: "u1",
      actorKind: "user",
      action: "workspace.update",
    });
    expect(insert).toHaveBeenCalledTimes(1);
    expect(values).toHaveBeenCalledWith({
      workspaceId: "w1",
      actorId: "u1",
      actorKind: "user",
      action: "workspace.update",
      target: null,
      meta: {},
    });
  });

  it("redacts secrets in meta at any depth", async () => {
    const { db, values } = fakeDb();
    await new AuditService(db).record({
      workspaceId: "w1",
      actorId: null,
      actorKind: "agent",
      action: "git.connect",
      target: "repo",
      meta: {
        repo: "a/b",
        token: "abc",
        nested: { apiKey: "k", list: [{ password: "p", ok: 1 }] },
      },
    });
    expect((values.mock.calls[0]?.[0] as { meta: unknown }).meta).toEqual({
      repo: "a/b",
      token: "[redacted]",
      nested: { apiKey: "[redacted]", list: [{ password: "[redacted]", ok: 1 }] },
    });
  });
});

describe("helpers", () => {
  it("keeps non-secret keys", () => {
    expect(redactMeta({ tokenId: "t1", role: "admin" })).toEqual({ tokenId: "t1", role: "admin" });
  });

  it("round-trips cursors and rejects garbage", () => {
    const cursor = { ts: "2026-10-06 12:00:00.123456+00", id: 7 };
    expect(decodeCursor(encodeCursor(cursor))).toEqual(cursor);
    expect(decodeCursor("not-a-cursor")).toBeNull();
    expect(decodeCursor(encodeCursor({ ts: "'; drop table x;--", id: 1 }))).toBeNull();
  });
});
