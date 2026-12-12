import { describe, expect, it } from "vitest";
import { nextDigest, defaultCommentSettings as defaults } from "./comment-settings";
import { renderCommentMail } from "./mail/comment-mail";
describe("comment delivery", () => {
  it("finds hourly and daily UTC boundaries and disables off", () => {
    const now = new Date("2026-01-31T23:59:59Z");
    expect(nextDigest({ ...defaults, digest: "off" }, now)).toBeNull();
    expect(nextDigest({ ...defaults, digest: "hourly" }, now)?.toISOString()).toBe(
      "2026-02-01T00:00:00.000Z",
    );
    expect(nextDigest(defaults, now)?.toISOString()).toBe("2026-02-01T08:00:00.000Z");
  });
  it("renders localized thread links and escapes project names", () => {
    const thread = { projectId: "abc", threadId: "xyz", projectName: "Review <1>", count: 2 };
    const mail = renderCommentMail("user@example.com", "it", "https://example.com", "digest", [
      thread,
    ]);
    expect(mail.text).toContain("Review <1> · 2 da leggere");
    expect(mail.html).toContain("Review &lt;1&gt;");
    expect(mail.text).toContain("https://example.com/p/abc?thread=xyz");
    expect(renderCommentMail("", null, "https://example.com", "mention", [thread]).subject).toBe(
      "You have 1 new mention in Review <1>",
    );
  });
});
