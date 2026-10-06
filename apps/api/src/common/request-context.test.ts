import { describe, expect, it } from "vitest";
import { redactUrl } from "./request-context";

describe("redactUrl", () => {
  it("leaves urls without a query untouched", () => {
    expect(redactUrl("/auth/verify")).toBe("/auth/verify");
  });

  it("replaces every query value and keeps the keys", () => {
    expect(redactUrl("/auth/verify?token=abc123&next=%2Fhome")).toBe(
      "/auth/verify?token=[redacted]&next=[redacted]",
    );
    expect(redactUrl("/x?flag")).toBe("/x?flag=[redacted]");
  });

  it("drops an empty query", () => {
    expect(redactUrl("/x?")).toBe("/x");
  });
});
