import { describe, expect, it } from "vitest";
import { CommentBody, mentionedUsers } from "./comment-body";
describe("comment body", () => {
  it("validates inline formatting, images and distinct mentions", () => {
    const userId = "c204ebf0-c685-4d47-97a3-411ed74a9884";
    const mention = { type: "mention", userId };
    const body = CommentBody.parse({
      nodes: [
        {
          type: "text",
          text: "Review",
          marks: ["bold", "italic", "code"],
          href: "https://example.com",
        },
        mention,
        mention,
        { type: "image", assetId: userId },
      ],
    });
    expect(mentionedUsers(body)).toEqual([userId]);
  });
  it.each([
    [],
    [{ type: "text", text: " " }],
    [{ type: "text", text: "x", href: "javascript:alert(1)" }],
    [{ type: "image", assetId: "invalid" }],
  ])("rejects malformed or empty content", (...nodes) => {
    expect(CommentBody.safeParse({ nodes }).success).toBe(false);
  });
});
