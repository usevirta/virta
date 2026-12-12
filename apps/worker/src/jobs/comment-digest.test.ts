import { deliverCommentMail } from "@virta/schema/mail";
import { describe, expect, it, vi } from "vitest";
import { runCommentDigest } from "./comment-digest";
import type { Db } from "@virta/schema/db";

vi.mock("@virta/schema/mail", () => ({ deliverCommentMail: vi.fn() }));

describe("comment digest worker", () => {
  it("continues delivering due accounts after an individual SMTP failure", async () => {
    const db = {
      selectDistinct: () => ({
        from: () => ({ where: () => Promise.resolve([{ id: "first" }, { id: "second" }]) }),
      }),
    } as unknown as Db;
    const deliver = vi.mocked(deliverCommentMail);
    deliver.mockRejectedValueOnce(new Error("SMTP unavailable")).mockResolvedValueOnce(undefined);
    const send = vi.fn();
    await expect(runCommentDigest(db, "https://virta.example", send)).rejects.toThrow(
      "Comment mail delivery failed",
    );
    expect(deliver.mock.calls.map((call) => call[1])).toEqual(["first", "second"]);
  });
});
